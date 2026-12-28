import type pg from "pg";
import { hashPassword } from "../auth/password.js";
import { createUser } from "../auth/repository.js";
import { migrate } from "../db/migrate.js";
import { demoMailbox, demoUser } from "./config.js";
import { connectDemoGmail } from "./routes.js";

/** Fictional people, companies and history. Dates are relative to now, so charts stay current. */

const companies = ["Northwind Labs", "Lumen Forge", "HarborByte", "Quillstack", "Cobalt Grid", "Fern Labs"];
const firstNames = ["Priya", "Marcus", "Elena", "Daniel", "Mei", "Noah", "Amara", "Lucas", "Sofia", "Omar", "Hana", "Theo"];
const lastNames = ["Raman", "Bell", "Sokolova", "Okafor", "Tanaka", "Lindqvist"];
const roles = ["University Recruiter", "Engineering Manager", "Senior Software Engineer", "Talent Partner", "Data Platform Lead", "Software Engineer"];

const profile = {
  version: 1,
  technicalSkills: ["Docker", "Git", "PostgreSQL", "Linux"],
  programmingLanguages: ["Python", "TypeScript", "Java", "SQL"],
  frameworks: ["React", "Express", "Flask"],
  interests: ["Backend engineering", "developer tools", "data platforms"],
  education: [{ school: "Lakeside State University", degree: "B.S.", field: "Computer Science", dates: "2023 - 2027" }],
  experience: [
    { title: "Software Engineering Intern", organization: "Brightpeak", dates: "June 2026 - August 2026", highlights: ["Built a REST API in Express used by the support team."] },
  ],
  projects: [{ name: "StudyBuddy", description: "A study-group scheduler built with React and Flask.", technologies: ["React", "Flask"] }],
};
const goal = "Find a Summer 2027 software engineering internship on a backend or developer tools team.";

const note = (first: string, company: string) =>
  `Hi ${first},\n\nI am studying Computer Science at Lakeside State University. I built StudyBuddy with React and Flask. Are there internship openings at ${company}, or do you have advice on applying?\n\nBest,\nJordan Avery`;
const nudge = (first: string) =>
  `Hi ${first},\n\nI am following up on my earlier note, in case it was buried. I built StudyBuddy with React and would still value any advice you have on applying.\n\nBest,\nJordan Avery`;

export async function isSeeded(pool: pg.Pool) {
  const exists = await pool.query("SELECT to_regclass('users') AS t");
  if (!exists.rows[0].t) return false;
  return Boolean((await pool.query("SELECT 1 FROM users WHERE email = $1", [demoUser.email])).rowCount);
}

/** Erases the demo database and fills it again. The caller has checked it is a demo database. */
export async function seedDemo(pool: pg.Pool, now = new Date()) {
  const database = (await pool.query<{ name: string }>("SELECT current_database() AS name")).rows[0]!.name;
  if (!database.endsWith("_demo")) throw new Error("Refusing to erase a database that is not a demo database");
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
  await migrate(pool);

  const user = (await createUser(pool, demoUser.email, await hashPassword(demoUser.password)))!;
  const ago = (days: number, hour = 14) => {
    const date = new Date(now.getTime() - days * 86_400_000);
    date.setUTCHours(hour, (days * 7) % 60, 0, 0);
    return date > now ? new Date(now.getTime() - 3_600_000) : date;
  };
  await pool.query("INSERT INTO resumes (user_id, filename, profile) VALUES ($1, 'sample-resume.pdf', $2)", [user.id, profile]);
  await pool.query("INSERT INTO sender_settings (user_id, name) VALUES ($1, 'Jordan Avery')", [user.id]);
  await pool.query("INSERT INTO outreach_goals (user_id, goal) VALUES ($1, $2)", [user.id, goal]);
  await connectDemoGmail(pool, user.id, true);

  // 60 contacts: the first 44 were emailed; the rest show the earlier steps.
  for (let i = 0; i < 60; i += 1) {
    const first = firstNames[i % firstNames.length]!;
    const last = lastNames[(i + Math.floor(i / firstNames.length)) % lastNames.length]!;
    const company = companies[(i * 5 + Math.floor(i / 7)) % companies.length]!;
    const domain = `${company.toLowerCase().replace(/\W/g, "")}.example`;
    const name = `${first} ${last}`;
    const email = `${first}.${last}${i}@${domain}`.toLowerCase();
    // Sent 1 to 88 days ago, more often recently.
    const sentDaysAgo = i < 44 ? 1 + Math.floor(((i * 37) % 44) ** 1.18) : 0;
    const contact = (
      await pool.query<{ id: number }>(
        "INSERT INTO contacts (user_id, name, email, company, role, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        [user.id, name, email, company, roles[(i * 3) % roles.length], ago(sentDaysAgo + 2 + (i % 4))],
      )
    ).rows[0]!.id;

    const draft = async (body: string, status: string, subject: string, followUpOf: number | null = null, at = ago(sentDaysAgo, 13)) =>
      (
        await pool.query<{ id: number }>(
          `INSERT INTO email_drafts (user_id, contact_id, recipient_name, recipient_email, purpose, subject, body, status, follow_up_of, created_at, updated_at)
           VALUES ($1,$2,$3,$4,'internship',$5,$6,$7,$8,$9,$9) RETURNING id`,
          [user.id, contact, name, email, subject, body, status, followUpOf, at],
        )
      ).rows[0]!.id;

    if (i >= 44) {
      if (i < 47) await draft(note(first, company), "draft", `Internship question for ${company}`, null, ago(1));
      else if (i === 47) await draft(note(first, company), "approved", `Internship question for ${company}`, null, ago(1));
      continue;
    }

    const subject = `Internship question for ${company}`;
    const thread = `demo-thread-${i}`;
    const replied = i % 4 === 1 || i % 9 === 3;
    const bounced = !replied && (i === 8 || i === 30);
    // Follow-ups go to people who stayed quiet, or who answered only after being nudged.
    const followUps = bounced || sentDaysAgo < 10 || i % 3 === 0 ? 0 : i % 5 === 0 && sentDaysAgo > 22 ? 2 : 1;
    const conversation = (
      await pool.query<{ id: number }>(
        `INSERT INTO conversations (user_id, account_email, thread_id, contact_id, recipient_name, recipient_email, company, subject,
           needs_check, checked_at, closed_at, rfc_message_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,false,$9,$10,$11,$12) RETURNING id`,
        [user.id, demoMailbox, thread, contact, name, email, company, subject, ago(0, 8),
          i === 26 || i === 40 ? ago(2) : null, `<demo-${i}@outreachai.example>`, ago(sentDaysAgo)],
      )
    ).rows[0]!.id;

    const gap = 8;
    let lastSent = sentDaysAgo;
    for (let n = 0; n <= followUps; n += 1) {
      const days = sentDaysAgo - n * gap;
      if (days < 0) break;
      lastSent = days;
      const body = n === 0 ? note(first, company) : nudge(first);
      const title = n === 0 ? subject : `Re: ${subject}`;
      const draftId = await draft(body, "sent", title, n === 0 ? null : conversation, ago(days, 13));
      await pool.query(
        `INSERT INTO gmail_sends (user_id, draft_id, sender_email, recipient_name, recipient_email, subject, body, message_id,
           status, gmail_message_id, gmail_thread_id, sent_at, created_at, updated_at, conversation_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'sent',$9,$10,$11,$11,$11,$12)`,
        [user.id, draftId, demoMailbox, name, email, title, body, `<demo-${i}-${n}@outreachai.example>`, `demo-msg-${i}-${n}`,
          thread, ago(days), conversation],
      );
    }

    const incoming = async (kind: string, from: string, days: number) =>
      pool.query(
        `INSERT INTO replies (user_id, conversation_id, gmail_message_id, from_email, from_name, kind, received_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [user.id, conversation, `demo-in-${i}-${kind}`, from, kind === "bounce" ? "Mail Delivery" : name, kind, ago(days, 17)],
      );
    if (replied) await incoming("reply", email, Math.max(0, lastSent - 1 - (i % 3)));
    else if (bounced) await incoming("bounce", `mailer-daemon@${domain}`, lastSent);
    else if (i === 14) await incoming("auto", email, lastSent);

    // One follow-up waiting for review.
    if (i === 6 && !replied) await draft(nudge(first), "draft", `Re: ${subject}`, conversation, ago(0, 9));
  }
  return user.id;
}
