using System.Data;
using Dapper;

namespace PlanAhead.Api;

/// <summary>
/// The database side of planning: placing items into days, the evening sweep, slot outcomes and closing a day.
/// Ported from the original Node server (src/server.js) with the same behaviour.
/// </summary>
public static class PlanService
{
    public static async Task<string> EnsurePlanAsync(IDbConnection c, UserRow user, string date, IDbTransaction? tx = null)
    {
        var id = await c.ExecuteScalarAsync<string?>("SELECT id FROM plan WHERE user_id=@uid AND plan_date=@date", new { uid = user.Id, date }, tx);
        if (id is not null) return id;
        return (await c.ExecuteScalarAsync<string>(
            @"INSERT INTO plan(id, org_id, user_id, plan_date) VALUES (@id, @org, @uid, @date)
              ON CONFLICT (user_id, plan_date) DO UPDATE SET plan_date=excluded.plan_date RETURNING id",
            new { id = PlanId(user.Id, date), org = user.OrgId, uid = user.Id, date }, tx))!;
    }

    /// <summary>
    /// A day's plan has the same id on the server and on every device ("&lt;user&gt;:&lt;date&gt;"), so a phone
    /// that starts a day while offline and the server's evening sweep make the same row, not two.
    /// The same goes for a closed day in day_history.
    /// </summary>
    public static string PlanId(string userId, string date) => $"{userId}:{date}";

    public static Task<IEnumerable<Slot>> SlotsAsync(IDbConnection c, string planId, IDbTransaction? tx = null) =>
        c.QueryAsync<Slot>("SELECT * FROM plan_slot WHERE plan_id=@planId ORDER BY start_time", new { planId }, tx);

    public static Task<InboxItem> ItemAsync(IDbConnection c, string id, IDbTransaction? tx = null) =>
        c.QuerySingleAsync<InboxItem>("SELECT * FROM inbox_item WHERE id=@id", new { id }, tx);

    public static Task<Slot> SlotAsync(IDbConnection c, string id, IDbTransaction? tx = null) =>
        c.QuerySingleAsync<Slot>("SELECT * FROM plan_slot WHERE id=@id", new { id }, tx);

    /// <summary>
    /// Puts a backlog item into a day at the first free gap (at or after its preferred time).
    /// Returns null if the day has no room, and the item stays in the backlog.
    /// </summary>
    public static async Task<Slot?> PlaceItemIntoDayAsync(IDbConnection c, UserRow user, string date, InboxItem item, IDbTransaction? tx = null)
    {
        var planId = await EnsurePlanAsync(c, user, date, tx);
        var existing = (await SlotsAsync(c, planId, tx)).Select(s => new TimeRange(s.StartTime, s.EndTime));
        var from = Engine.ToMin(item.PreferredTime ?? user.WorkStart);
        var place = Engine.FindSameDaySlot(user.Day, existing, from, Math.Max(5, item.DurationMin));
        if (place is null) return null;
        var id = Ids.New();
        await c.ExecuteAsync(
            @"INSERT INTO plan_slot(id, plan_id, user_id, inbox_item_id, start_time, end_time, text, type, status, origin, priority, rollover_count, recurring)
              VALUES (@id, @planId, @uid, @itemId, @start, @end, @text, @type, 'scheduled', 'inbox', @priority, @rc, @recurring)",
            new { id, planId, uid = user.Id, itemId = item.Id, start = place.StartTime, end = place.EndTime, text = item.Text, type = item.Type,
                  priority = item.Priority, rc = item.RolloverCount, recurring = item.Recurring }, tx);
        await c.ExecuteAsync("UPDATE inbox_item SET planned_for=@date WHERE id=@id", new { date, id = item.Id }, tx);
        return await SlotAsync(c, id, tx);
    }

    /// <summary>Places every eligible backlog item that fits into a day. Never moves slots that already exist.</summary>
    public static async Task<(int Placed, int Eligible)> SweepAsync(IDbConnection c, UserRow user, string date)
    {
        var items = (await c.QueryAsync<InboxItem>(
            @"SELECT * FROM inbox_item WHERE user_id=@uid AND planned_for IS NULL AND (scheduled_for IS NULL OR scheduled_for <= @date)
              ORDER BY priority, (preferred_time IS NULL), preferred_time, created_at",
            new { uid = user.Id, date })).ToList();
        var placed = 0;
        foreach (var it in items)
            if (await PlaceItemIntoDayAsync(c, user, date, it) is not null) placed++;
        return (placed, items.Count);
    }

    public static async Task<string> NewItemAsync(IDbConnection c, UserRow user, IDbTransaction? tx, string text, string type, int duration, int priority,
        string source, string? comment = null, string? scheduledFor = null, string? preferredTime = null, int rolloverCount = 0, bool recurring = false, string? contactId = null)
    {
        var id = Ids.New();
        await c.ExecuteAsync(
            @"INSERT INTO inbox_item(id, org_id, user_id, text, type, duration_min, priority, source, comment, scheduled_for, preferred_time, rollover_count, recurring, contact_id)
              VALUES (@id, @org, @uid, @text, @type, @duration, @priority, @source, @comment, @scheduledFor, @preferredTime, @rolloverCount, @recurring, @contactId)",
            new { id, org = user.OrgId, uid = user.Id, text, type, duration, priority, source, comment, scheduledFor, preferredTime, rolloverCount, recurring, contactId }, tx);
        return id;
    }

    /// <summary>
    /// Undo what the slot's previous outcome created (a same-day retry, or a follow-up item), so changing
    /// an outcome doesn't leave duplicates. Returns an error message if that next step already has its own outcome.
    /// </summary>
    private static async Task<string?> UndoPreviousOutcomeAsync(IDbConnection c, Slot slot, IDbTransaction tx)
    {
        if (slot.OutcomeArtifactType == "plan_slot")
        {
            var retry = await c.QuerySingleOrDefaultAsync<Slot>("SELECT * FROM plan_slot WHERE id=@id", new { id = slot.OutcomeArtifactId }, tx);
            if (retry is null) return null;
            if (retry.Status != "scheduled")
                return $"Can't change this outcome: the retry it made (\"{retry.Text}\" at {retry.StartTime}) already has its own outcome. Change or delete that one first.";
            await c.ExecuteAsync("DELETE FROM plan_slot WHERE id=@id", new { id = retry.Id }, tx);
        }
        else if (slot.OutcomeArtifactType == "inbox_item")
        {
            var item = await c.QuerySingleOrDefaultAsync<InboxItem>("SELECT * FROM inbox_item WHERE id=@id", new { id = slot.OutcomeArtifactId }, tx);
            if (item is null) return null;
            // Its placed slot, plus any same-day retry of it (a retry keeps the link, so it keeps the contact).
            var placed = (await c.QueryAsync<Slot>("SELECT * FROM plan_slot WHERE inbox_item_id=@id", new { id = item.Id }, tx)).ToList();
            var moved = placed.FirstOrDefault(p => p.Status != "scheduled");
            if (moved is not null)
                return $"Can't change this outcome: the follow-up it made (\"{item.Text}\") was already marked {moved.Status.Replace('_', ' ')}. Change or delete that one first.";
            await c.ExecuteAsync("DELETE FROM plan_slot WHERE inbox_item_id=@id", new { id = item.Id }, tx);
            await c.ExecuteAsync("DELETE FROM inbox_item WHERE id=@id", new { id = item.Id }, tx);
        }
        return null;
    }

    public record OutcomeResult(Slot Slot, bool? RescheduledSameDay = null, string? At = null, bool? MovedToBacklog = null, string? Error = null);

    /// <summary>The contact a slot is about (through the backlog item it came from), so next steps keep it.</summary>
    private static Task<string?> ContactOfItemAsync(IDbConnection c, string? itemId, IDbTransaction tx) =>
        itemId is null ? Task.FromResult<string?>(null)
            : c.ExecuteScalarAsync<string?>("SELECT contact_id FROM inbox_item WHERE id=@id", new { id = itemId }, tx);

    public static async Task<OutcomeResult> SetOutcomeAsync(IDbConnection c, UserRow user, Slot slot, string outcome, string? comment, string? followUpDate, string? followUpTime)
    {
        using var tx = c.BeginTransaction();
        if (slot.Status != "scheduled")
        {
            var err = await UndoPreviousOutcomeAsync(c, slot, tx);
            if (err is not null) return new OutcomeResult(slot, Error: err);
        }
        var date = await c.ExecuteScalarAsync<string>("SELECT plan_date FROM plan WHERE id=@id", new { id = slot.PlanId }, tx) ?? throw new InvalidOperationException("plan missing");
        var minutes = Engine.SlotMinutes(slot.StartTime, slot.EndTime);
        var contactId = await ContactOfItemAsync(c, slot.InboxItemId, tx);
        string? artifactType = null, artifactId = null;
        OutcomeResult result;

        switch (outcome)
        {
            case "done":
                if (slot.Recurring)
                {
                    // A daily item comes back tomorrow at the same time.
                    var next = Engine.AddDays(date, 1);
                    var recId = await NewItemAsync(c, user, tx, slot.Text, slot.Type, minutes, slot.Priority, "manual", scheduledFor: next, preferredTime: slot.StartTime, recurring: true, contactId: contactId);
                    await PlaceItemIntoDayAsync(c, user, next, await ItemAsync(c, recId, tx), tx);
                }
                result = new OutcomeResult(slot);
                break;
            case "not_done":
                result = new OutcomeResult(slot);
                break;
            case "no_answer":
            {
                // Try again later today; if the day is full, back to the backlog at high priority.
                var others = (await SlotsAsync(c, slot.PlanId, tx)).Where(s => s.Id != slot.Id).Select(s => new TimeRange(s.StartTime, s.EndTime));
                var retry = Engine.FindSameDaySlot(user.Day, others, Engine.ToMin(slot.EndTime), minutes);
                if (retry is not null)
                {
                    artifactType = "plan_slot"; artifactId = Ids.New();
                    await c.ExecuteAsync(
                        @"INSERT INTO plan_slot(id, plan_id, user_id, inbox_item_id, start_time, end_time, text, type, status, origin, priority, rollover_count, recurring)
                          VALUES (@id, @planId, @uid, @itemId, @start, @end, @text, @type, 'scheduled', 'inbox', @priority, @rc, @recurring)",
                        new { id = artifactId, planId = slot.PlanId, uid = user.Id, itemId = slot.InboxItemId, start = retry.StartTime, end = retry.EndTime, text = slot.Text, type = slot.Type,
                              priority = slot.Priority, rc = slot.RolloverCount + 1, recurring = slot.Recurring }, tx);
                    result = new OutcomeResult(slot, RescheduledSameDay: true, At: retry.StartTime);
                }
                else
                {
                    artifactType = "inbox_item";
                    artifactId = await NewItemAsync(c, user, tx, slot.Text, slot.Type, minutes, 1, "rollover", comment, rolloverCount: slot.RolloverCount + 1, recurring: slot.Recurring, contactId: contactId);
                    result = new OutcomeResult(slot, RescheduledSameDay: false, MovedToBacklog: true);
                }
                break;
            }
            default: // needs_followup | meeting_set
            {
                if (!Engine.IsDate(followUpDate)) return new OutcomeResult(slot, Error: "Pick a follow-up date.");
                if (followUpTime is not null && !Engine.IsTime(followUpTime)) return new OutcomeResult(slot, Error: "Time should look like 15:00.");
                artifactType = "inbox_item";
                artifactId = await NewItemAsync(c, user, tx, slot.Text, outcome == "meeting_set" ? "meeting" : "followup", minutes, slot.Priority, "manual", comment,
                    followUpDate, followUpTime, slot.RolloverCount + 1, slot.Recurring, contactId);
                await PlaceItemIntoDayAsync(c, user, followUpDate!, await ItemAsync(c, artifactId, tx), tx);
                result = new OutcomeResult(slot);
                break;
            }
        }

        await c.ExecuteAsync(
            "UPDATE plan_slot SET status=@outcome, comment=@comment, outcome_artifact_type=@artifactType, outcome_artifact_id=@artifactId WHERE id=@id",
            new { outcome, comment, artifactType, artifactId, id = slot.Id }, tx);
        var updated = await SlotAsync(c, slot.Id, tx);
        tx.Commit();
        return result with { Slot = updated };
    }

    public static async Task<Engine.CloseResult?> CloseDayAsync(IDbConnection c, UserRow user, string date)
    {
        using var tx = c.BeginTransaction();
        var planId = await c.ExecuteScalarAsync<string?>("SELECT id FROM plan WHERE user_id=@uid AND plan_date=@date", new { uid = user.Id, date }, tx);
        if (planId is null) return null;
        var r = Engine.CloseOutDay(await SlotsAsync(c, planId, tx));
        await c.ExecuteAsync(
            @"INSERT INTO day_history(id, org_id, user_id, plan_date, planned_count, done_count, not_done_count)
              VALUES (@id, @org, @uid, @date, @planned, @done, @notDone)",
            new { id = PlanId(user.Id, date), org = user.OrgId, uid = user.Id, date, planned = r.PlannedCount, done = r.DoneCount, notDone = r.NotDoneCount }, tx);
        foreach (var it in r.RolloverItems)
            await NewItemAsync(c, user, tx, it.Text, it.Type, it.DurationMin, 1, "rollover", it.Comment, rolloverCount: it.RolloverCount,
                contactId: await ContactOfItemAsync(c, it.InboxItemId, tx));
        // Rolled-over slots are now back in the backlog; mark them so closing twice doesn't duplicate them.
        await c.ExecuteAsync("UPDATE plan_slot SET status='not_done' WHERE plan_id=@planId AND origin <> 'calendar' AND status='scheduled'", new { planId }, tx);
        tx.Commit();
        return r;
    }
}
