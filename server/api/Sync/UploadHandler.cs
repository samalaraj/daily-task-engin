using System.Text.Json;
using Dapper;
using Npgsql;

namespace PlanAhead.Api.Sync;

/// <summary>One change made on a device: PUT (new or whole row), PATCH (some columns) or DELETE.</summary>
public record CrudOp(string Op, string Type, string Id, Dictionary<string, JsonElement>? Data);
public record UploadRequest(List<CrudOp>? Batch);

/// <summary>
/// Saves the changes a phone or browser made, often while it had no internet. Each device does the
/// planning itself (placing items, outcomes, closing a day: packages/core/src/data/local.ts), so the
/// server only checks that every change is the person's own and looks right, then saves it.
/// PowerSync then sends the saved rows to the person's other devices.
///
/// A change that is not allowed or no longer fits (for example its plan was deleted on another device)
/// is skipped and kept in upload_rejected. It is never retried forever, so one bad change can't block
/// the rest of the device's queue. Anything else (database down) fails the request, and the device
/// sends the whole batch again later; every step here is safe to repeat.
/// </summary>
public class UploadHandler(Db db, ILogger<UploadHandler> log)
{
    private record TableSpec(string[] Columns, string[] Required, bool HasOrg, bool Put, bool Patch, bool Delete);

    // Columns a device may write, per table. Anything else in a change is ignored.
    // user_id and org_id always come from the signed-in person, never from the device.
    private static readonly Dictionary<string, TableSpec> Tables = new()
    {
        ["inbox_item"] = new(
            ["text", "type", "duration_min", "priority", "source", "planned_for", "scheduled_for", "preferred_time", "comment",
             "rollover_count", "recurring", "contact_id", "created_at"],
            ["text"], HasOrg: true, Put: true, Patch: true, Delete: true),
        // A plan is just "this person's day". Its id is "<user id>:<date>" on every device, so two phones
        // that both start the same day offline make the same row.
        ["plan"] = new(["plan_date"], ["plan_date"], HasOrg: true, Put: true, Patch: false, Delete: false),
        ["plan_slot"] = new(
            ["plan_id", "inbox_item_id", "start_time", "end_time", "text", "type", "status", "priority", "origin", "comment",
             "rollover_count", "outcome_artifact_type", "outcome_artifact_id", "recurring"],
            ["plan_id", "start_time", "end_time", "text"], HasOrg: false, Put: true, Patch: true, Delete: true),
        ["contact"] = new(
            ["name", "phone", "email", "company", "notes", "photo_data_url", "created_at"],
            ["name"], HasOrg: true, Put: true, Patch: true, Delete: true),
        ["day_history"] = new(
            ["plan_date", "planned_count", "done_count", "not_done_count"],
            ["plan_date", "planned_count", "done_count", "not_done_count"], HasOrg: true, Put: true, Patch: false, Delete: false),
    };

    private static readonly HashSet<string> IntColumns =
        ["duration_min", "priority", "rollover_count", "planned_count", "done_count", "not_done_count"];
    private static readonly HashSet<string> BoolColumns = ["recurring"];
    private static readonly HashSet<string> TimeColumns = ["created_at"];
    private static readonly string[] Types = ["task", "meeting", "followup"];

    public async Task<(int Applied, int Skipped)> ApplyAsync(UserRow me, List<CrudOp> batch)
    {
        int applied = 0, skipped = 0;
        await using var c = await db.OpenAsync();
        foreach (var op in batch)
        {
            string? problem;
            try { problem = await ApplyOneAsync(c, me, op); }
            catch (PostgresException e) when (e.SqlState.StartsWith("22") || e.SqlState.StartsWith("23"))
            {
                // Bad data or a broken link (e.g. the item it points to was deleted elsewhere).
                problem = e.MessageText;
            }
            if (problem is null) { applied++; continue; }
            skipped++;
            log.LogWarning("Skipped {Op} {Type}/{Id} from {User}: {Problem}", op.Op, op.Type, op.Id, me.Id, problem);
            await RejectAsync(c, me.Id, op, problem);
        }
        return (applied, skipped);
    }

    private async Task RejectAsync(NpgsqlConnection c, string userId, CrudOp op, string reason)
    {
        try
        {
            await c.ExecuteAsync(
                "INSERT INTO upload_rejected(user_id, op, table_name, row_id, data, reason) VALUES (@userId, @op, @table, @rowId, @data::jsonb, @reason)",
                new { userId, op = op.Op, table = op.Type, rowId = op.Id, data = JsonSerializer.Serialize(op.Data ?? []), reason });
        }
        catch (Exception e) { log.LogError(e, "Could not record a skipped change"); }
    }

    /// <summary>Saves one change. Returns null when saved (or nothing to do), otherwise why it was skipped.</summary>
    private static async Task<string?> ApplyOneAsync(NpgsqlConnection c, UserRow me, CrudOp op)
    {
        if (!Tables.TryGetValue(op.Type, out var spec)) return "this kind of row can't be changed from a device";
        if (string.IsNullOrWhiteSpace(op.Id) || op.Id.Length > 100) return "missing id";
        var data = op.Data ?? [];

        // Only the columns the device may write, converted and checked.
        var values = new Dictionary<string, object?>();
        foreach (var col in spec.Columns)
        {
            if (!data.TryGetValue(col, out var raw)) continue;
            var v = Convert(col, raw);
            if (Check(col, v) is { } err) return err;
            values[col] = v;
        }

        // Links must point at the person's own rows.
        if (values.TryGetValue("plan_id", out var planRef) && planRef is string pid)
        {
            var resolved = await ResolvePlanAsync(c, me, pid);
            if (resolved is null) return "its day plan isn't there any more";
            values["plan_id"] = resolved;
        }
        if (values.TryGetValue("inbox_item_id", out var itemRef) && itemRef is string iid &&
            !await OwnsAsync(c, "inbox_item", iid, me.Id)) return "the item it belongs to isn't there any more";
        if (values.TryGetValue("contact_id", out var contactRef) && contactRef is string cid &&
            !await OwnsAsync(c, "contact", cid, me.Id)) values["contact_id"] = null; // keep the task, drop the link

        var args = new DynamicParameters();
        args.Add("id", op.Id);
        args.Add("me", me.Id);
        args.Add("org", me.OrgId);
        foreach (var (k, v) in values) args.Add(k, v);

        switch (op.Op)
        {
            case "PUT" when spec.Put:
            {
                foreach (var r in spec.Required)
                    if (!values.TryGetValue(r, out var rv) || rv is null) return $"{r} is missing";
                if (op.Type == "plan_slot" && values.TryGetValue("origin", out var origin) && origin as string == "calendar")
                    return "calendar blocks come from the calendar, not from a device";
                var cols = new List<string> { "id", "user_id" };
                var vals = new List<string> { "@id", "@me" };
                if (spec.HasOrg) { cols.Add("org_id"); vals.Add("@org"); }
                cols.AddRange(values.Keys);
                vals.AddRange(values.Keys.Select(k => "@" + k));
                var insert = $"INSERT INTO {op.Type} ({string.Join(", ", cols)}) VALUES ({string.Join(", ", vals)})";
                string sql;
                if (!spec.Patch)
                {
                    // Plans and closed days are made once (by id, or by person + date).
                    sql = insert + " ON CONFLICT DO NOTHING";
                    await c.ExecuteAsync(sql, args);
                    return null;
                }
                var sets = values.Keys.Where(k => k != "created_at").Select(k => $"{k} = excluded.{k}");
                sql = insert + $" ON CONFLICT (id) DO UPDATE SET {string.Join(", ", sets)} WHERE {op.Type}.user_id = @me";
                var n = await c.ExecuteAsync(sql, args);
                return n == 0 ? "that row belongs to someone else" : null;
            }

            case "PATCH" when spec.Patch:
            {
                if (values.Count == 0) return null;
                foreach (var r in spec.Required)
                    if (values.TryGetValue(r, out var rv) && rv is null) return $"{r} can't be empty";
                var sets = values.Keys.Where(k => k != "created_at").Select(k => $"{k} = @{k}").ToList();
                if (sets.Count == 0) return null;
                // No row: it was deleted on another device. Nothing to do.
                await c.ExecuteAsync($"UPDATE {op.Type} SET {string.Join(", ", sets)} WHERE id = @id AND user_id = @me", args);
                return null;
            }

            case "DELETE" when spec.Delete:
                await c.ExecuteAsync($"DELETE FROM {op.Type} WHERE id = @id AND user_id = @me", args);
                return null;

            default:
                return $"{op.Op} isn't allowed on {op.Type}";
        }
    }

    /// <summary>
    /// The person's plan for a slot. A device may know a plan only by its "&lt;user&gt;:&lt;date&gt;" id while the
    /// server made the same day earlier under another id; both mean the same day.
    /// </summary>
    private static async Task<string?> ResolvePlanAsync(NpgsqlConnection c, UserRow me, string planId)
    {
        if (await OwnsAsync(c, "plan", planId, me.Id)) return planId;
        var prefix = me.Id + ":";
        if (!planId.StartsWith(prefix) || !Engine.IsDate(planId[prefix.Length..])) return null;
        return await c.ExecuteScalarAsync<string?>("SELECT id FROM plan WHERE user_id = @uid AND plan_date = @date",
            new { uid = me.Id, date = planId[prefix.Length..] });
    }

    private static Task<bool> OwnsAsync(NpgsqlConnection c, string table, string id, string userId) =>
        c.ExecuteScalarAsync<bool>($"SELECT EXISTS(SELECT 1 FROM {table} WHERE id = @id AND user_id = @userId)", new { id, userId });

    private static object? Convert(string column, JsonElement v)
    {
        if (v.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined) return null;
        if (BoolColumns.Contains(column))
            return v.ValueKind switch
            {
                JsonValueKind.True => true,
                JsonValueKind.False => false,
                JsonValueKind.Number => v.GetDouble() != 0,
                _ => v.ToString() is "1" or "true",
            };
        if (IntColumns.Contains(column))
            return v.ValueKind == JsonValueKind.Number ? (int)Math.Round(v.GetDouble())
                : int.TryParse(v.ToString(), out var n) ? n : null;
        if (TimeColumns.Contains(column))
            return DateTimeOffset.TryParse(v.ToString(), System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.AssumeUniversal, out var t) ? t.ToUniversalTime() : DateTimeOffset.UtcNow;
        var s = v.ValueKind == JsonValueKind.String ? v.GetString() : v.GetRawText();
        return string.IsNullOrEmpty(s) ? null : s;
    }

    /// <summary>The same rules the REST endpoints use (PlanEndpoints), for values a device sends.</summary>
    private static string? Check(string column, object? v) => column switch
    {
        "type" when v is not null && !Types.Contains(v) => "type must be task, meeting or followup",
        "status" when v is not null && !Engine.Statuses.Contains(v) => "unknown status",
        "origin" when v is not null && v as string is not ("inbox" or "manual" or "calendar") => "unknown origin",
        "source" when v is not null && v as string is not ("manual" or "voice" or "rollover" or "calendar_sync") => "unknown source",
        "outcome_artifact_type" when v is not null && v as string is not ("plan_slot" or "inbox_item") => "unknown outcome link",
        "start_time" or "end_time" or "preferred_time" when v is not null && !Engine.IsTime(v as string) => "times should look like 14:30",
        "plan_date" or "planned_for" or "scheduled_for" when v is not null && !Engine.IsDate(v as string) => "dates should look like 2026-12-11",
        "priority" when v is int p && p is < 1 or > 3 => "priority should be 1, 2 or 3",
        "duration_min" when v is int d && d is < 5 or > 720 => "duration should be 5 to 720 minutes",
        "text" or "name" when v is string s && s.Length > 2000 => "too long",
        "photo_data_url" when v is string s && s.Length > 2_000_000 => "photo too large",
        _ => null,
    };
}
