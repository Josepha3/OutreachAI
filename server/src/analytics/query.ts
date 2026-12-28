import type pg from "pg";
import { getInterval, MAX_FOLLOW_UPS } from "../tracking/repository.js";

/**
 * Every figure on the dashboard, computed by PostgreSQL in one statement so they describe
 * the same moment. Definitions are in docs/PHASE9.md. Only counts, days and company names
 * leave the database: no addresses, names or message text.
 */

export type Range = { from: string | null; to: string | null; timeZone: string };

export type Analytics = {
  summary: {
    totalContacts: number;
    contacted: number;
    tracked: number;
    replied: number;
    bounced: number;
    followedUp: number;
    repliedAfterFollowUp: number;
    emailsSent: number;
    followUpsSent: number;
    repliesReceived: number;
    awaitingReply: number;
    uncertain: number;
    simulated: number;
  };
  bucket: "day" | "week" | "month";
  activity: { date: string; emails: number; followUps: number; replies: number }[];
  statuses: { status: string; count: number }[];
  funnel: { contacts: number; drafted: number; emailed: number; replied: number };
  stages: { followUps: number; conversations: number; replied: number }[];
  companies: { company: string; tracked: number; replied: number }[];
};

export const MIN_COMPANY_CONVERSATIONS = 3;

// $1 user, $2 from, $3 to, $4 time zone, $5 follow-up interval in days,
// $6 follow-up limit, $7 smallest company sample
export const ANALYTICS_SQL = `
WITH bounds AS (
  SELECT coalesce($2::date::timestamp AT TIME ZONE $4, '-infinity') AS lo,
         coalesce(($3::date + 1)::timestamp AT TIME ZONE $4, 'infinity') AS hi
),
sends AS MATERIALIZED (
  SELECT conversation_id, status, sent_at, created_at,
         row_number() OVER (PARTITION BY coalesce(conversation_id, -id), status ORDER BY sent_at, id) AS nth
  FROM gmail_sends WHERE user_id = $1 AND status <> 'failed'
),
reply AS (
  SELECT conversation_id,
         count(*) FILTER (WHERE kind = 'reply')::int AS replies,
         min(received_at) FILTER (WHERE kind = 'reply') AS first_reply,
         bool_or(kind = 'bounce') AS bounced
  FROM replies WHERE user_id = $1 GROUP BY conversation_id
),
conv AS MATERIALIZED (
  SELECT c.id, c.contact_id, c.recipient_email, c.company, c.closed_at, c.dismissed_at, c.postponed_until,
         c.manual_outbound_at, c.thread_id, c.unavailable,
         s.sent, s.uncertain, s.first_sent, s.second_sent, s.third_sent, s.last_sent,
         coalesce(r.replies, 0) AS replies, r.first_reply, coalesce(r.bounced, false) AS bounced,
         (c.checked_at IS NOT NULL OR r.conversation_id IS NOT NULL) AS tracked
  FROM conversations c
  JOIN (SELECT conversation_id,
          count(*) FILTER (WHERE status = 'sent')::int AS sent,
          bool_or(status <> 'sent') AS uncertain,
          min(sent_at) FILTER (WHERE status = 'sent') AS first_sent,
          min(sent_at) FILTER (WHERE status = 'sent' AND nth = 2) AS second_sent,
          min(sent_at) FILTER (WHERE status = 'sent' AND nth = 3) AS third_sent,
          max(sent_at) FILTER (WHERE status = 'sent') AS last_sent
        FROM sends GROUP BY conversation_id) s ON s.conversation_id = c.id
  LEFT JOIN reply r ON r.conversation_id = c.id
  WHERE c.user_id = $1
),
-- Conversations are grouped by when their first email went out.
cohort AS MATERIALIZED (
  SELECT conv.* FROM conv, bounds WHERE first_sent >= lo AND first_sent < hi
),
events AS MATERIALIZED (
  SELECT e.kind, e.at FROM (
    SELECT CASE WHEN nth = 1 THEN 'email' ELSE 'followUp' END AS kind, sent_at AS at FROM sends WHERE status = 'sent'
    UNION ALL
    SELECT 'reply', received_at FROM replies WHERE user_id = $1 AND kind = 'reply'
  ) e, bounds WHERE e.at >= lo AND e.at < hi
),
span AS (
  SELECT coalesce($2::date, (SELECT min(at) AT TIME ZONE $4 FROM events)::date) AS first_day,
         coalesce($3::date, (now() AT TIME ZONE $4)::date) AS last_day
),
size AS (
  SELECT CASE WHEN last_day - first_day <= 31 THEN 'day'
              WHEN last_day - first_day <= 182 THEN 'week' ELSE 'month' END AS unit
  FROM span
),
buckets AS (
  SELECT g AS day FROM span, size,
    generate_series(date_trunc(unit, first_day::timestamp), date_trunc(unit, last_day::timestamp),
                    ('1 ' || unit)::interval) AS g
  WHERE EXISTS (SELECT 1 FROM events)
),
counted AS (
  SELECT date_trunc(unit, at AT TIME ZONE $4) AS day,
         count(*) FILTER (WHERE kind = 'email')::int AS emails,
         count(*) FILTER (WHERE kind = 'followUp')::int AS "followUps",
         count(*) FILTER (WHERE kind = 'reply')::int AS replies
  FROM events, size GROUP BY 1
),
activity AS (
  SELECT to_char(b.day, 'YYYY-MM-DD') AS date, coalesce(c.emails, 0) AS emails,
         coalesce(c."followUps", 0) AS "followUps", coalesce(c.replies, 0) AS replies
  FROM buckets b LEFT JOIN counted c USING (day) ORDER BY b.day
),
-- The same precedence as derive() in tracking/repository.ts; a test keeps them equal.
states AS MATERIALIZED (
  SELECT c.id, c.recipient_email,
    CASE
      WHEN c.uncertain THEN 'uncertain'
      WHEN c.closed_at IS NOT NULL THEN 'closed'
      WHEN c.replies > 0 THEN 'replied'
      WHEN c.bounced THEN 'bounced'
      WHEN d.follow_up_of IS NOT NULL THEN 'follow_up_drafted'
      WHEN c.thread_id IS NOT NULL AND NOT c.unavailable AND c.sent > 0 AND c.dismissed_at IS NULL
           AND c.sent - 1 < $6
           AND coalesce(c.postponed_until,
                 greatest(c.last_sent, c.manual_outbound_at) + $5 * interval '24 hours') <= now()
        THEN 'follow_up_due'
      ELSE 'awaiting_reply'
    END AS status
  FROM conv c
  LEFT JOIN email_drafts d ON d.follow_up_of = c.id AND d.status IN ('draft', 'approved')
),
people AS (
  SELECT p.id,
    EXISTS (SELECT 1 FROM email_drafts d WHERE d.user_id = $1 AND d.contact_id = p.id) AS drafted,
    coalesce(bool_or(c.sent > 0), false) AS emailed,
    coalesce(bool_or(c.replies > 0), false) AS replied
  FROM contacts p CROSS JOIN bounds b
  LEFT JOIN conv c ON c.contact_id = p.id
  WHERE p.user_id = $1 AND p.created_at >= b.lo AND p.created_at < b.hi
  GROUP BY p.id
)
SELECT json_build_object(
  'summary', (SELECT json_build_object(
    'totalContacts', (SELECT count(*) FROM contacts WHERE user_id = $1),
    'contacted', count(*),
    'tracked', count(*) FILTER (WHERE tracked),
    'replied', count(*) FILTER (WHERE replies > 0),
    'bounced', count(*) FILTER (WHERE bounced),
    'followedUp', count(*) FILTER (WHERE tracked AND sent > 1),
    'repliedAfterFollowUp', count(*) FILTER (WHERE first_reply >= second_sent),
    'emailsSent', (SELECT count(*) FROM events WHERE kind <> 'reply'),
    'followUpsSent', (SELECT count(*) FROM events WHERE kind = 'followUp'),
    'repliesReceived', (SELECT count(*) FROM events WHERE kind = 'reply'),
    'awaitingReply', (SELECT count(DISTINCT lower(recipient_email)) FROM states
                      WHERE status IN ('awaiting_reply', 'follow_up_due', 'follow_up_drafted')),
    'uncertain', (SELECT count(*) FROM sends, bounds
                  WHERE status <> 'sent' AND created_at >= lo AND created_at < hi),
    'simulated', (SELECT count(*) FROM sent_messages, bounds WHERE user_id = $1 AND sent_at >= lo AND sent_at < hi)
  ) FROM cohort),
  'bucket', (SELECT unit FROM size),
  'activity', (SELECT coalesce(json_agg(activity), '[]') FROM activity),
  'statuses', (SELECT coalesce(json_agg(json_build_object('status', status, 'count', n)), '[]')
               FROM (SELECT s.status, count(*) AS n FROM states s JOIN cohort USING (id)
                     GROUP BY s.status ORDER BY n DESC, s.status) t),
  'funnel', (SELECT json_build_object(
    'contacts', count(*),
    'drafted', count(*) FILTER (WHERE drafted OR emailed),
    'emailed', count(*) FILTER (WHERE emailed),
    'replied', count(*) FILTER (WHERE emailed AND replied)) FROM people),
  'stages', (SELECT json_agg(json_build_object('followUps', n, 'conversations', conversations, 'replied', replied) ORDER BY n)
    FROM (SELECT n,
            count(c.id) AS conversations,
            count(c.id) FILTER (WHERE CASE n
              WHEN 0 THEN c.first_reply < coalesce(c.second_sent, 'infinity')
              WHEN 1 THEN c.first_reply >= c.second_sent AND c.first_reply < coalesce(c.third_sent, 'infinity')
              ELSE c.first_reply >= c.third_sent END) AS replied
          FROM generate_series(0, $6) AS n
          LEFT JOIN cohort c ON c.tracked AND c.sent > n
          GROUP BY n) t),
  'companies', (SELECT coalesce(json_agg(t), '[]') FROM (
    SELECT min(company) AS company, count(*) AS tracked, count(*) FILTER (WHERE replies > 0) AS replied
    FROM cohort WHERE tracked AND company <> ''
    GROUP BY lower(company) HAVING count(*) >= $7
    ORDER BY count(*) DESC, lower(company) LIMIT 8) t)
) AS analytics`;

export async function analyticsParams(pool: pg.Pool, userId: number, range: Range) {
  return [userId, range.from, range.to, range.timeZone, await getInterval(pool, userId), MAX_FOLLOW_UPS, MIN_COMPANY_CONVERSATIONS];
}

export async function getAnalytics(pool: pg.Pool, userId: number, range: Range): Promise<Analytics> {
  const params = await analyticsParams(pool, userId, range);
  const client = await pool.connect();
  try {
    // The planner overestimates this query's cost and compiles it (JIT), which took longer
    // than running it: about 2 of 3.5 seconds at 100,000 conversations. See docs/BENCHMARKS.md.
    await client.query("BEGIN; SET LOCAL jit = off");
    const result = await client.query<{ analytics: Analytics }>(ANALYTICS_SQL, params);
    await client.query("COMMIT");
    client.release();
    return result.rows[0]!.analytics;
  } catch (error) {
    client.release(true); // discard the connection rather than reuse a broken transaction
    throw error;
  }
}
