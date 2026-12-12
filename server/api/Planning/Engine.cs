namespace PlanAhead.Api;

public record WorkDay(string WorkStart, string WorkEnd, string LunchStart, int LunchDurMin);
public record TimeRange(string StartTime, string EndTime);

/// <summary>
/// The scheduling rules. A copy of packages/core/src/logic/engine.ts (the apps use that one);
/// change both together.
/// </summary>
public static class Engine
{
    public static readonly string[] Outcomes = ["done", "not_done", "no_answer", "needs_followup", "meeting_set"];
    public static readonly string[] Statuses = ["scheduled", .. Outcomes];
    private static readonly string[] Resolved = ["needs_followup", "meeting_set", "no_answer"];

    public static int ToMin(string t)
    {
        var p = t.Split(':');
        return int.Parse(p[0]) * 60 + int.Parse(p[1]);
    }

    public static string ToTime(int min)
    {
        min = ((min % 1440) + 1440) % 1440;
        return $"{min / 60:D2}:{min % 60:D2}";
    }

    public static bool IsTime(string? t) =>
        t is { Length: 5 } && t[2] == ':' && int.TryParse(t[..2], out var h) && int.TryParse(t[3..], out var m) && h is >= 0 and < 24 && m is >= 0 and < 60;

    public static bool IsDate(string? d) => d is not null && DateOnly.TryParseExact(d, "yyyy-MM-dd", out _);

    /// <summary>Walk forward from fromMin to the first gap of durationMin that overlaps no block and ends by workEnd.</summary>
    public static int? FindFreeSlot(IEnumerable<(int Start, int End)> blocks, int workEnd, int fromMin, int durationMin)
    {
        var cursor = fromMin;
        foreach (var b in blocks.OrderBy(b => b.Start))
        {
            if (cursor >= b.End) continue;
            if (cursor + durationMin <= b.Start) break;
            cursor = Math.Max(cursor, b.End);
        }
        return cursor + durationMin > workEnd ? null : cursor;
    }

    /// <summary>The next open gap today after afterMin, among the day's other slots and lunch.</summary>
    public static TimeRange? FindSameDaySlot(WorkDay day, IEnumerable<TimeRange> otherSlots, int afterMin, int durationMin)
    {
        var lunch = ToMin(day.LunchStart);
        var blocks = otherSlots.Select(s => (ToMin(s.StartTime), ToMin(s.EndTime))).Append((lunch, lunch + day.LunchDurMin));
        var start = FindFreeSlot(blocks, ToMin(day.WorkEnd), afterMin, durationMin);
        return start is null ? null : new TimeRange(ToTime(start.Value), ToTime(start.Value + durationMin));
    }

    public static int SlotMinutes(string start, string end) => Math.Max(5, ToMin(end) - ToMin(start));

    public record Rollover(string Text, string Type, int DurationMin, string? Comment, int RolloverCount, string? InboxItemId = null);
    public record CloseResult(int PlannedCount, int DoneCount, int ResolvedCount, int NotDoneCount, List<Rollover> RolloverItems);

    /// <summary>Count the day, and list unfinished work to roll back into the backlog at high priority.</summary>
    public static CloseResult CloseOutDay(IEnumerable<Slot> slots)
    {
        var own = slots.Where(s => s.Origin != "calendar").ToList();
        var notDone = own.Where(s => s.Status != "done" && !Resolved.Contains(s.Status)).ToList();
        return new CloseResult(
            own.Count,
            own.Count(s => s.Status == "done"),
            own.Count(s => Resolved.Contains(s.Status)),
            notDone.Count,
            notDone.Select(s => new Rollover(s.Text, s.Type, SlotMinutes(s.StartTime, s.EndTime), s.Comment, s.RolloverCount + 1, s.InboxItemId)).ToList());
    }

    public static bool InQuietHours(int nowMin, string quietStart, string quietEnd)
    {
        int s = ToMin(quietStart), e = ToMin(quietEnd);
        return s < e ? nowMin >= s && nowMin < e : nowMin >= s || nowMin < e;
    }

    /// <summary>Local date ("yyyy-MM-dd") and time ("HH:mm") now in a time zone.</summary>
    public static (string Date, string Time) Now(string timeZone, DateTimeOffset? at = null)
    {
        TimeZoneInfo tz;
        try { tz = TimeZoneInfo.FindSystemTimeZoneById(timeZone); } catch { tz = TimeZoneInfo.Utc; }
        var local = TimeZoneInfo.ConvertTime(at ?? DateTimeOffset.UtcNow, tz);
        return (local.ToString("yyyy-MM-dd"), local.ToString("HH:mm"));
    }

    public static string AddDays(string date, int n) => DateOnly.ParseExact(date, "yyyy-MM-dd").AddDays(n).ToString("yyyy-MM-dd");
}
