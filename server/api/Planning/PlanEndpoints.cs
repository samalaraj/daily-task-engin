using Dapper;
using PlanAhead.Api.Auth;

namespace PlanAhead.Api;

public record NewItemRequest(string? Text, string? Type, int? DurationMin, int? Priority, string? Source, string? ScheduledFor,
    string? PreferredTime, bool? Recurring, string? ContactId);
public record NewSlotRequest(string? Text, string? StartTime, string? EndTime, string? Type);
public record SlotUpdate(string? Text, string? StartTime, string? EndTime, string? Type, string? Status);
public record OutcomeRequest(string Outcome, string? Comment, string? FollowUpDate, string? FollowUpTime);
public record CalendarEventRequest(string? ExternalId, string? EventDate, string? StartTime, string? EndTime, string? Text, string? Source);
public record ContactRequest(string? Name, string? Phone, string? Email, string? Company, string? Notes, string? PhotoDataUrl);

/// <summary>Backlog, plans, slots, contacts, history and search. Every route acts on the signed-in person's own rows.</summary>
public static class PlanEndpoints
{
    private static readonly string[] Types = ["task", "meeting", "followup"];
    private static IResult Bad(string error) => Results.BadRequest(new { error });
    private static IResult NotFound() => Results.NotFound(new { error = "Not found." });

    private static string? ValidateItem(string? type, int? duration, int? priority, string? scheduledFor, string? preferredTime)
    {
        if (type is not null && !Types.Contains(type)) return "Type must be task, meeting or followup.";
        if (duration is < 5 or > 720) return "Duration should be between 5 and 720 minutes.";
        if (priority is < 1 or > 3) return "Priority should be 1 (high), 2 or 3 (low).";
        if (!string.IsNullOrEmpty(scheduledFor) && !Engine.IsDate(scheduledFor)) return "Date should look like 2026-12-11.";
        if (!string.IsNullOrEmpty(preferredTime) && !Engine.IsTime(preferredTime)) return "Time should look like 14:30.";
        return null;
    }

    private static string? Blank(string? s) => string.IsNullOrWhiteSpace(s) ? null : s.Trim();

    public static void Map(WebApplication app)
    {
        var api = app.MapGroup("/api").AddEndpointFilter<RequireUser>();

        // ---------- Backlog ----------
        api.MapGet("/inbox", async (HttpContext ctx, Db db, string? all) =>
        {
            await using var c = await db.OpenAsync();
            var sql = all == "1"
                ? "SELECT * FROM inbox_item WHERE user_id=@uid ORDER BY priority, created_at"
                : "SELECT * FROM inbox_item WHERE user_id=@uid AND planned_for IS NULL ORDER BY priority, created_at";
            return Results.Ok(await c.QueryAsync<InboxItem>(sql, new { uid = ctx.Me().Id }));
        });

        // An item with a date goes straight into that day (first free gap, at or after its time).
        api.MapPost("/inbox", async (NewItemRequest r, HttpContext ctx, Db db) =>
        {
            if (string.IsNullOrWhiteSpace(r.Text)) return Bad("Say what needs doing.");
            var err = ValidateItem(r.Type, r.DurationMin, r.Priority, r.ScheduledFor, r.PreferredTime);
            if (err is not null) return Bad(err);
            var me = ctx.Me();
            await using var c = await db.OpenAsync();
            if (r.ContactId is not null && !await c.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM contact WHERE id=@id AND user_id=@uid)", new { id = r.ContactId, uid = me.Id }))
                return Bad("That contact wasn't found.");
            var id = await PlanService.NewItemAsync(c, me, null, r.Text.Trim(), r.Type ?? "task", r.DurationMin ?? 30, r.Priority ?? 2,
                r.Source == "voice" ? "voice" : "manual", scheduledFor: Blank(r.ScheduledFor), preferredTime: Blank(r.PreferredTime),
                recurring: r.Recurring ?? false, contactId: r.ContactId);
            Slot? placed = null;
            if (Blank(r.ScheduledFor) is { } date) placed = await PlanService.PlaceItemIntoDayAsync(c, me, date, await PlanService.ItemAsync(c, id));
            return Results.Created($"/api/inbox/{id}", new { item = await PlanService.ItemAsync(c, id), placed_slot = placed });
        });

        api.MapPatch("/inbox/{id}", async (string id, Dictionary<string, System.Text.Json.JsonElement> body, HttpContext ctx, Db db) =>
        {
            var me = ctx.Me();
            await using var c = await db.OpenAsync();
            if (!await c.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM inbox_item WHERE id=@id AND user_id=@uid)", new { id, uid = me.Id })) return NotFound();
            string? Str(string k) => body.TryGetValue(k, out var v) && v.ValueKind == System.Text.Json.JsonValueKind.String ? Blank(v.GetString()) : null;
            int? Int(string k) => body.TryGetValue(k, out var v) && v.ValueKind == System.Text.Json.JsonValueKind.Number ? v.GetInt32() : null;
            var err = ValidateItem(Str("type"), Int("duration_min"), Int("priority"), Str("scheduled_for"), Str("preferred_time"));
            if (err is not null) return Bad(err);
            var sets = new List<string>();
            var args = new DynamicParameters(new { id });
            foreach (var k in new[] { "text", "type", "scheduled_for", "preferred_time" })
                if (body.ContainsKey(k)) { sets.Add($"{k}=@{k}"); args.Add(k, Str(k)); }
            foreach (var k in new[] { "duration_min", "priority" })
                if (Int(k) is { } n) { sets.Add($"{k}=@{k}"); args.Add(k, n); }
            if (body.ContainsKey("contact_id"))
            {
                var cid = Str("contact_id");
                if (cid is not null && !await c.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM contact WHERE id=@cid AND user_id=@uid)", new { cid, uid = me.Id }))
                    return Bad("That contact wasn't found.");
                sets.Add("contact_id=@contact_id"); args.Add("contact_id", cid);
            }
            if (body.TryGetValue("recurring", out var rec)) { sets.Add("recurring=@recurring"); args.Add("recurring", rec.ValueKind == System.Text.Json.JsonValueKind.True); }
            if (body.ContainsKey("text") && Str("text") is null) return Bad("Say what needs doing.");
            if (sets.Count > 0) await c.ExecuteAsync($"UPDATE inbox_item SET {string.Join(", ", sets)} WHERE id=@id", args);
            var item = await PlanService.ItemAsync(c, id);
            Slot? placed = null;
            if (item.PlannedFor is null && item.ScheduledFor is not null)
            {
                placed = await PlanService.PlaceItemIntoDayAsync(c, me, item.ScheduledFor, item);
                item = await PlanService.ItemAsync(c, id);
            }
            return Results.Ok(new { item, placed_slot = placed });
        });

        api.MapDelete("/inbox/{id}", async (string id, HttpContext ctx, Db db) =>
        {
            await using var c = await db.OpenAsync();
            var n = await c.ExecuteAsync("DELETE FROM inbox_item WHERE id=@id AND user_id=@uid", new { id, uid = ctx.Me().Id });
            return n == 0 ? NotFound() : Results.Ok(new { ok = true });
        });

        // ---------- Calendar (fixed blocks) ----------
        api.MapPost("/calendar-events", async (CalendarEventRequest r, HttpContext ctx, Db db) =>
        {
            if (!Engine.IsDate(r.EventDate) || !Engine.IsTime(r.StartTime) || !Engine.IsTime(r.EndTime) || string.IsNullOrWhiteSpace(r.Text))
                return Bad("event_date, start_time, end_time and text are needed.");
            var me = ctx.Me();
            await using var c = await db.OpenAsync();
            var id = Ids.New();
            await c.ExecuteAsync(
                @"INSERT INTO calendar_event(id, org_id, user_id, external_id, event_date, start_time, end_time, text, source)
                  VALUES (@id, @org, @uid, @ext, @date, @start, @end, @text, @source)",
                new { id, org = me.OrgId, uid = me.Id, ext = r.ExternalId, date = r.EventDate, start = r.StartTime, end = r.EndTime, text = r.Text, source = r.Source ?? "google" });
            // Show it in that day's plan as a fixed block.
            var planId = await PlanService.EnsurePlanAsync(c, me, r.EventDate!);
            await c.ExecuteAsync(
                @"INSERT INTO plan_slot(id, plan_id, user_id, start_time, end_time, text, type, origin) VALUES (@sid, @planId, @uid, @start, @end, @text, 'meeting', 'calendar')",
                new { sid = Ids.New(), planId, uid = me.Id, start = r.StartTime, end = r.EndTime, text = r.Text });
            return Results.Created($"/api/calendar-events/{id}", new { id });
        });

        // ---------- Plans ----------
        api.MapGet("/plans/{date}", async (string date, HttpContext ctx, Db db) =>
        {
            if (!Engine.IsDate(date)) return Bad("Date should look like 2026-12-11.");
            await using var c = await db.OpenAsync();
            var id = await c.ExecuteScalarAsync<string?>("SELECT id FROM plan WHERE user_id=@uid AND plan_date=@date", new { uid = ctx.Me().Id, date });
            if (id is null) return Results.NotFound(new { error = "No plan for that date." });
            return Results.Ok(new { id, plan_date = date, slots = await PlanService.SlotsAsync(c, id) });
        });

        // The evening sweep, on demand: places whatever backlog items fit. Never touches existing slots.
        api.MapPost("/plans/{date}/sweep", async (string date, HttpContext ctx, Db db) =>
        {
            if (!Engine.IsDate(date)) return Bad("Date should look like 2026-12-11.");
            await using var c = await db.OpenAsync();
            var (placed, eligible) = await PlanService.SweepAsync(c, ctx.Me(), date);
            var id = await PlanService.EnsurePlanAsync(c, ctx.Me(), date);
            return Results.Ok(new { id, plan_date = date, placed_count = placed, total_eligible = eligible, slots = await PlanService.SlotsAsync(c, id) });
        });

        api.MapPost("/plans/{date}/slots", async (string date, NewSlotRequest r, HttpContext ctx, Db db) =>
        {
            var me = ctx.Me();
            var start = Blank(r.StartTime) ?? me.WorkStart;
            if (!Engine.IsDate(date) || !Engine.IsTime(start) || (Blank(r.EndTime) is { } e0 && !Engine.IsTime(e0))) return Bad("Check the date and times.");
            if (r.Type is not null && !Types.Contains(r.Type)) return Bad("Type must be task, meeting or followup.");
            var end = Blank(r.EndTime) ?? Engine.ToTime(Engine.ToMin(start) + 30);
            await using var c = await db.OpenAsync();
            var planId = await PlanService.EnsurePlanAsync(c, me, date);
            var id = Ids.New();
            await c.ExecuteAsync(
                @"INSERT INTO plan_slot(id, plan_id, user_id, start_time, end_time, text, type, origin) VALUES (@id, @planId, @uid, @start, @end, @text, @type, 'manual')",
                new { id, planId, uid = me.Id, start, end, text = Blank(r.Text) ?? "New item", type = r.Type ?? "task" });
            return Results.Created($"/api/slots/{id}", await PlanService.SlotAsync(c, id));
        });

        api.MapPost("/plans/{date}/close", async (string date, HttpContext ctx, Db db) =>
        {
            await using var c = await db.OpenAsync();
            if (await c.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM day_history WHERE user_id=@uid AND plan_date=@date)", new { uid = ctx.Me().Id, date }))
                return Results.Conflict(new { error = "This day is already closed." });
            var r = await PlanService.CloseDayAsync(c, ctx.Me(), date);
            return r is null ? Results.NotFound(new { error = "No plan for that date." }) : Results.Ok(r);
        });

        // ---------- Slots ----------
        static async Task<Slot?> OwnSlot(Npgsql.NpgsqlConnection c, string id, string uid) =>
            await c.QuerySingleOrDefaultAsync<Slot>("SELECT * FROM plan_slot WHERE id=@id AND user_id=@uid", new { id, uid });

        api.MapPatch("/slots/{id}", async (string id, SlotUpdate r, HttpContext ctx, Db db) =>
        {
            await using var c = await db.OpenAsync();
            if (await OwnSlot(c, id, ctx.Me().Id) is null) return NotFound();
            if (r.Status is not null && !Engine.Statuses.Contains(r.Status)) return Bad("Unknown status.");
            if ((r.StartTime is not null && !Engine.IsTime(r.StartTime)) || (r.EndTime is not null && !Engine.IsTime(r.EndTime))) return Bad("Times should look like 14:30.");
            if (r.Type is not null && !Types.Contains(r.Type)) return Bad("Type must be task, meeting or followup.");
            await c.ExecuteAsync(
                @"UPDATE plan_slot SET text=COALESCE(@Text, text), start_time=COALESCE(@StartTime, start_time), end_time=COALESCE(@EndTime, end_time),
                  type=COALESCE(@Type, type), status=COALESCE(@Status, status) WHERE id=@id",
                new { r.Text, r.StartTime, r.EndTime, r.Type, r.Status, id });
            return Results.Ok(await PlanService.SlotAsync(c, id));
        });

        api.MapDelete("/slots/{id}", async (string id, HttpContext ctx, Db db) =>
        {
            await using var c = await db.OpenAsync();
            var n = await c.ExecuteAsync("DELETE FROM plan_slot WHERE id=@id AND user_id=@uid", new { id, uid = ctx.Me().Id });
            return n == 0 ? NotFound() : Results.Ok(new { ok = true });
        });

        api.MapPost("/slots/{id}/outcome", async (string id, OutcomeRequest r, HttpContext ctx, Db db) =>
        {
            if (!Engine.Outcomes.Contains(r.Outcome)) return Bad("Unknown outcome.");
            await using var c = await db.OpenAsync();
            var slot = await OwnSlot(c, id, ctx.Me().Id);
            if (slot is null) return NotFound();
            var res = await PlanService.SetOutcomeAsync(c, ctx.Me(), slot, r.Outcome, Blank(r.Comment), Blank(r.FollowUpDate), Blank(r.FollowUpTime));
            if (res.Error is not null) return Results.Conflict(new { error = res.Error });
            return Results.Ok(new { slot = res.Slot, rescheduled_same_day = res.RescheduledSameDay, at = res.At, moved_to_backlog = res.MovedToBacklog });
        });

        // ---------- History and search ----------
        api.MapGet("/history", async (HttpContext ctx, Db db) =>
        {
            await using var c = await db.OpenAsync();
            return Results.Ok(await c.QueryAsync<DayHistory>(
                "SELECT plan_date, planned_count, done_count, not_done_count FROM day_history WHERE user_id=@uid ORDER BY plan_date DESC LIMIT 60", new { uid = ctx.Me().Id }));
        });

        api.MapGet("/search", async (string? q, HttpContext ctx, Db db) =>
        {
            q = q?.Trim();
            if (string.IsNullOrEmpty(q)) return Results.Ok(new { inbox = Array.Empty<object>(), slots = Array.Empty<object>(), contacts = Array.Empty<object>() });
            var like = $"%{q.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_")}%";
            var uid = ctx.Me().Id;
            await using var c = await db.OpenAsync();
            return Results.Ok(new
            {
                inbox = await c.QueryAsync<InboxItem>("SELECT * FROM inbox_item WHERE user_id=@uid AND text ILIKE @like ORDER BY created_at DESC LIMIT 50", new { uid, like }),
                slots = await c.QueryAsync<Slot>(
                    "SELECT s.*, p.plan_date FROM plan_slot s JOIN plan p ON p.id = s.plan_id WHERE s.user_id=@uid AND s.text ILIKE @like ORDER BY p.plan_date DESC LIMIT 50", new { uid, like }),
                contacts = await c.QueryAsync<Contact>("SELECT * FROM contact WHERE user_id=@uid AND (name ILIKE @like OR company ILIKE @like) ORDER BY created_at DESC LIMIT 50", new { uid, like }),
            });
        });

        // ---------- Contacts ----------
        api.MapGet("/contacts", async (string? q, HttpContext ctx, Db db) =>
        {
            await using var c = await db.OpenAsync();
            var like = string.IsNullOrWhiteSpace(q) ? null : $"%{q.Trim().Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_")}%";
            return Results.Ok(await c.QueryAsync<Contact>(
                @"SELECT * FROM contact WHERE user_id=@uid AND (@like::text IS NULL OR name ILIKE @like OR company ILIKE @like OR phone ILIKE @like OR email ILIKE @like)
                  ORDER BY created_at DESC", new { uid = ctx.Me().Id, like }));
        });

        api.MapPost("/contacts", async (ContactRequest r, HttpContext ctx, Db db) =>
        {
            if (string.IsNullOrWhiteSpace(r.Name)) return Bad("A name is needed.");
            var me = ctx.Me();
            await using var c = await db.OpenAsync();
            var id = Ids.New();
            await c.ExecuteAsync(
                @"INSERT INTO contact(id, org_id, user_id, name, phone, email, company, notes, photo_data_url)
                  VALUES (@id, @org, @uid, @name, @phone, @email, @company, @notes, @photo)",
                new { id, org = me.OrgId, uid = me.Id, name = r.Name.Trim(), phone = Blank(r.Phone), email = Blank(r.Email), company = Blank(r.Company), notes = Blank(r.Notes), photo = Blank(r.PhotoDataUrl) });
            return Results.Created($"/api/contacts/{id}", await c.QuerySingleAsync<Contact>("SELECT * FROM contact WHERE id=@id", new { id }));
        });

        api.MapPatch("/contacts/{id}", async (string id, ContactRequest r, HttpContext ctx, Db db) =>
        {
            if (r.Name is not null && string.IsNullOrWhiteSpace(r.Name)) return Bad("A name is needed.");
            await using var c = await db.OpenAsync();
            var n = await c.ExecuteAsync(
                @"UPDATE contact SET name=COALESCE(@Name, name),
                    phone=CASE WHEN @Phone::text IS NULL THEN phone ELSE NULLIF(@Phone, '') END,
                    email=CASE WHEN @Email::text IS NULL THEN email ELSE NULLIF(@Email, '') END,
                    company=CASE WHEN @Company::text IS NULL THEN company ELSE NULLIF(@Company, '') END,
                    notes=CASE WHEN @Notes::text IS NULL THEN notes ELSE NULLIF(@Notes, '') END,
                    photo_data_url=CASE WHEN @PhotoDataUrl::text IS NULL THEN photo_data_url ELSE NULLIF(@PhotoDataUrl, '') END
                  WHERE id=@id AND user_id=@uid",
                new { r.Name, r.Phone, r.Email, r.Company, r.Notes, r.PhotoDataUrl, id, uid = ctx.Me().Id });
            return n == 0 ? NotFound() : Results.Ok(await c.QuerySingleAsync<Contact>("SELECT * FROM contact WHERE id=@id", new { id }));
        });

        api.MapDelete("/contacts/{id}", async (string id, HttpContext ctx, Db db) =>
        {
            await using var c = await db.OpenAsync();
            var n = await c.ExecuteAsync("DELETE FROM contact WHERE id=@id AND user_id=@uid", new { id, uid = ctx.Me().Id });
            return n == 0 ? NotFound() : Results.Ok(new { ok = true });
        });

        api.MapGet("/contacts/{id}/followups", async (string id, HttpContext ctx, Db db) =>
        {
            var uid = ctx.Me().Id;
            await using var c = await db.OpenAsync();
            if (!await c.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM contact WHERE id=@id AND user_id=@uid)", new { id, uid })) return NotFound();
            return Results.Ok(new
            {
                inbox = await c.QueryAsync<InboxItem>("SELECT * FROM inbox_item WHERE contact_id=@id AND user_id=@uid ORDER BY created_at DESC", new { id, uid }),
                slots = await c.QueryAsync<Slot>(
                    @"SELECT s.*, p.plan_date FROM plan_slot s JOIN plan p ON p.id = s.plan_id JOIN inbox_item i ON i.id = s.inbox_item_id
                      WHERE i.contact_id=@id AND s.user_id=@uid ORDER BY p.plan_date DESC", new { id, uid }),
            });
        });
    }
}
