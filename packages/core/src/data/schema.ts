import { column, Schema, Table } from '@powersync/common';

// The copy of the person's own data kept on each phone and in each browser, so PlanAhead works
// with no internet. Mirrors server/db/001_initial.sql; server/powersync/sync-config.yaml says which
// rows each person gets. PowerSync adds the text "id" column. Booleans are 0/1 integers here.

const app_user = new Table({
  org_id: column.text,
  name: column.text,
  phone: column.text,
  email: column.text,
  work_start: column.text,
  work_end: column.text,
  lunch_start: column.text,
  lunch_dur_min: column.integer,
  auto_generate_time: column.text,
  reminder_lead_min: column.integer,
  quiet_start: column.text,
  quiet_end: column.text,
  notify_email: column.integer,
  notify_push: column.integer,
  notify_sound: column.text,
  card_company: column.text,
  card_title: column.text,
  card_email: column.text,
  card_linkedin: column.text,
});

const organization = new Table({
  name: column.text,
  timezone: column.text,
});

const contact = new Table(
  {
    org_id: column.text,
    user_id: column.text,
    name: column.text,
    phone: column.text,
    email: column.text,
    company: column.text,
    notes: column.text,
    photo_data_url: column.text,
    created_at: column.text,
  },
  { indexes: { user: ['user_id'] } },
);

const inbox_item = new Table(
  {
    org_id: column.text,
    user_id: column.text,
    text: column.text,
    type: column.text,
    duration_min: column.integer,
    priority: column.integer,
    source: column.text,
    planned_for: column.text,
    scheduled_for: column.text,
    preferred_time: column.text,
    comment: column.text,
    rollover_count: column.integer,
    recurring: column.integer,
    contact_id: column.text,
    created_at: column.text,
  },
  { indexes: { user_planned: ['user_id', 'planned_for'], contact: ['contact_id'] } },
);

const plan = new Table(
  {
    org_id: column.text,
    user_id: column.text,
    plan_date: column.text,
    generated_at: column.text,
  },
  { indexes: { user_date: ['user_id', 'plan_date'] } },
);

const plan_slot = new Table(
  {
    plan_id: column.text,
    user_id: column.text,
    inbox_item_id: column.text,
    start_time: column.text,
    end_time: column.text,
    text: column.text,
    type: column.text,
    status: column.text,
    priority: column.integer,
    origin: column.text,
    comment: column.text,
    rollover_count: column.integer,
    outcome_artifact_type: column.text,
    outcome_artifact_id: column.text,
    recurring: column.integer,
    lead_reminder_sent: column.integer,
    callback_reminder_sent: column.integer,
  },
  { indexes: { plan: ['plan_id'], item: ['inbox_item_id'] } },
);

const calendar_event = new Table(
  {
    org_id: column.text,
    user_id: column.text,
    external_id: column.text,
    event_date: column.text,
    start_time: column.text,
    end_time: column.text,
    text: column.text,
    source: column.text,
  },
  { indexes: { user_date: ['user_id', 'event_date'] } },
);

const day_history = new Table(
  {
    org_id: column.text,
    user_id: column.text,
    plan_date: column.text,
    planned_count: column.integer,
    done_count: column.integer,
    not_done_count: column.integer,
    closed_at: column.text,
  },
  { indexes: { user_date: ['user_id', 'plan_date'] } },
);

export const AppSchema = new Schema({
  app_user,
  organization,
  contact,
  inbox_item,
  plan,
  plan_slot,
  calendar_event,
  day_history,
});

/** Tables whose changes should refresh the screens. */
export const SYNCED_TABLES = Object.keys(AppSchema.props);

export type Database = (typeof AppSchema)['types'];
