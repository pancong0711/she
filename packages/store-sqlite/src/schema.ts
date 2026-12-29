/** SQLite schema migrations for the SHE control-plane store. */

import type { DatabaseSync } from 'node:sqlite'

export interface SqliteMigration {
  readonly version: number
  readonly name: string
  /** Plain SQL migration. May be empty when `apply` performs the work. */
  readonly sql: string
  /** Optional TypeScript migration for conditional schema repair. */
  readonly apply?: (db: DatabaseSync) => void
}

export const SQLITE_STORE_MIGRATIONS: readonly SqliteMigration[] = [
  {
    version: 1,
    name: 'initial control-plane schema',
    sql: `
      CREATE TABLE IF NOT EXISTS topics (
        id TEXT PRIMARY KEY,
        conversation_key TEXT NOT NULL,
        display_no TEXT,
        title TEXT NOT NULL,
        workspace_key TEXT NOT NULL,
        status TEXT NOT NULL,
        active_task_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_active_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_topics_conversation
        ON topics(conversation_key, status, created_at);

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        topic_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        status TEXT NOT NULL,
        priority TEXT NOT NULL,
        risk TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        request_excerpt TEXT NOT NULL,
        idempotency_key TEXT,
        attachments_json TEXT NOT NULL,
        agent_session_id TEXT,
        sandbox_name TEXT,
        report_artifact_id TEXT,
        error_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        started_at INTEGER,
        finished_at INTEGER,
        UNIQUE(topic_id, seq)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_idempotency
        ON tasks(idempotency_key)
        WHERE idempotency_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_tasks_topic
        ON tasks(topic_id, seq);

      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        file_name TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        storage_ref TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_artifacts_task
        ON artifacts(task_id, created_at);

      CREATE TABLE IF NOT EXISTS leases (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL UNIQUE,
        topic_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        acquired_at INTEGER NOT NULL,
        heartbeat_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        ttl_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_leases_expiry
        ON leases(expires_at);

      CREATE TABLE IF NOT EXISTS events (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        cursor TEXT NOT NULL UNIQUE,
        aggregate_type TEXT NOT NULL,
        aggregate_id TEXT NOT NULL,
        type TEXT NOT NULL,
        occurred_at INTEGER NOT NULL,
        idempotency_key TEXT,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_sequence
        ON events(sequence);
    `,
  },
  {
    version: 2,
    name: 'ephemeral task request spool',
    sql: `
      CREATE TABLE IF NOT EXISTS task_requests (
        task_id TEXT PRIMARY KEY,
        request_text TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 3,
    name: 'topic bindings agent sessions and task targets',
    sql: `
      ALTER TABLE topics ADD COLUMN description TEXT;
      ALTER TABLE topics ADD COLUMN default_agent_id TEXT;
      ALTER TABLE topics ADD COLUMN concurrency_policy TEXT;
      ALTER TABLE topics ADD COLUMN tags_json TEXT;

      ALTER TABLE tasks ADD COLUMN agent_id TEXT;
      ALTER TABLE tasks ADD COLUMN schedule_id TEXT;
      ALTER TABLE tasks ADD COLUMN parent_task_id TEXT;
      ALTER TABLE tasks ADD COLUMN lane_key TEXT;
      ALTER TABLE tasks ADD COLUMN session_mode TEXT;
      CREATE INDEX IF NOT EXISTS idx_tasks_lane
        ON tasks(topic_id, lane_key, seq);

      CREATE TABLE IF NOT EXISTS conversation_bindings (
        id TEXT PRIMARY KEY,
        topic_id TEXT NOT NULL,
        conversation_key TEXT NOT NULL,
        channel TEXT NOT NULL,
        external_chat_id TEXT,
        external_thread_id TEXT,
        display_name TEXT,
        active INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_bindings_active_conversation
        ON conversation_bindings(conversation_key)
        WHERE active = 1;
      CREATE INDEX IF NOT EXISTS idx_bindings_topic
        ON conversation_bindings(topic_id, created_at);

      CREATE TABLE IF NOT EXISTS agent_sessions (
        id TEXT PRIMARY KEY,
        topic_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        adapter_id TEXT NOT NULL,
        sandbox_name TEXT,
        workspace_key TEXT NOT NULL,
        external_session_id TEXT,
        state TEXT NOT NULL,
        last_task_id TEXT,
        last_activity_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        metadata_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_topic
        ON agent_sessions(topic_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_sessions_agent
        ON agent_sessions(agent_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_sessions_sandbox
        ON agent_sessions(sandbox_name, created_at);
    `,
  },
  {
    version: 4,
    name: 'persisted agent registrations',
    sql: `
      CREATE TABLE IF NOT EXISTS agent_registrations (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        kind TEXT NOT NULL,
        adapter_id TEXT NOT NULL,
        runtime TEXT NOT NULL,
        endpoint TEXT,
        sandbox_name TEXT,
        workspace_key TEXT,
        credential_ref TEXT,
        capabilities_json TEXT NOT NULL,
        health TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        version TEXT,
        detail TEXT,
        metadata_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_checked_at INTEGER,
        last_seen_at INTEGER
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_registrations_sandbox
        ON agent_registrations(sandbox_name)
        WHERE sandbox_name IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_agent_registrations_runtime
        ON agent_registrations(runtime, updated_at);
    `,
  },
  {
    version: 5,
    name: 'durable schedules and scheduler leases',
    sql: `
      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        topic_id TEXT NOT NULL,
        title TEXT NOT NULL,
        request_text TEXT NOT NULL,
        status TEXT NOT NULL,
        trigger_kind TEXT NOT NULL,
        cron_expression TEXT,
        timezone TEXT,
        interval_ms INTEGER,
        run_at INTEGER,
        start_at INTEGER,
        missed_run_policy TEXT NOT NULL,
        agent_id TEXT,
        agent_session_id TEXT,
        session_mode TEXT NOT NULL,
        priority TEXT NOT NULL,
        risk TEXT NOT NULL,
        next_run_at INTEGER,
        last_run_at INTEGER,
        last_task_id TEXT,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_schedules_due
        ON schedules(status, next_run_at);
      CREATE INDEX IF NOT EXISTS idx_schedules_topic
        ON schedules(topic_id, created_at);

      CREATE TABLE IF NOT EXISTS schedule_runs (
        id TEXT PRIMARY KEY,
        schedule_id TEXT NOT NULL,
        scheduled_for INTEGER NOT NULL,
        cause TEXT NOT NULL,
        status TEXT NOT NULL,
        task_id TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(schedule_id, scheduled_for)
      );
      CREATE INDEX IF NOT EXISTS idx_schedule_runs_schedule
        ON schedule_runs(schedule_id, scheduled_for DESC);

      CREATE TABLE IF NOT EXISTS scheduler_leases (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        acquired_at INTEGER NOT NULL,
        heartbeat_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        ttl_ms INTEGER NOT NULL
      );
    `,
  },
  {
    version: 6,
    name: 'aggregate relationship triggers',
    sql: `
      CREATE TRIGGER IF NOT EXISTS trg_tasks_topic_insert
      BEFORE INSERT ON tasks
      WHEN NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
      BEGIN SELECT RAISE(ABORT, 'tasks.topic_id references missing topic'); END;
      CREATE TRIGGER IF NOT EXISTS trg_tasks_topic_update
      BEFORE UPDATE OF topic_id ON tasks
      WHEN NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
      BEGIN SELECT RAISE(ABORT, 'tasks.topic_id references missing topic'); END;

      CREATE TRIGGER IF NOT EXISTS trg_agent_sessions_topic_insert
      BEFORE INSERT ON agent_sessions
      WHEN NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
      BEGIN SELECT RAISE(ABORT, 'agent_sessions.topic_id references missing topic'); END;
      CREATE TRIGGER IF NOT EXISTS trg_agent_sessions_topic_update
      BEFORE UPDATE OF topic_id ON agent_sessions
      WHEN NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
      BEGIN SELECT RAISE(ABORT, 'agent_sessions.topic_id references missing topic'); END;

      CREATE TRIGGER IF NOT EXISTS trg_conversation_bindings_topic_insert
      BEFORE INSERT ON conversation_bindings
      WHEN NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
      BEGIN SELECT RAISE(ABORT, 'conversation_bindings.topic_id references missing topic'); END;
      CREATE TRIGGER IF NOT EXISTS trg_conversation_bindings_topic_update
      BEFORE UPDATE OF topic_id ON conversation_bindings
      WHEN NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
      BEGIN SELECT RAISE(ABORT, 'conversation_bindings.topic_id references missing topic'); END;

      CREATE TRIGGER IF NOT EXISTS trg_schedules_topic_insert
      BEFORE INSERT ON schedules
      WHEN NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
      BEGIN SELECT RAISE(ABORT, 'schedules.topic_id references missing topic'); END;
      CREATE TRIGGER IF NOT EXISTS trg_schedules_topic_update
      BEFORE UPDATE OF topic_id ON schedules
      WHEN NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
      BEGIN SELECT RAISE(ABORT, 'schedules.topic_id references missing topic'); END;

      CREATE TRIGGER IF NOT EXISTS trg_schedule_runs_schedule_insert
      BEFORE INSERT ON schedule_runs
      WHEN NOT EXISTS (SELECT 1 FROM schedules WHERE id = NEW.schedule_id)
      BEGIN SELECT RAISE(ABORT, 'schedule_runs.schedule_id references missing schedule'); END;
      CREATE TRIGGER IF NOT EXISTS trg_schedule_runs_schedule_update
      BEFORE UPDATE OF schedule_id ON schedule_runs
      WHEN NOT EXISTS (SELECT 1 FROM schedules WHERE id = NEW.schedule_id)
      BEGIN SELECT RAISE(ABORT, 'schedule_runs.schedule_id references missing schedule'); END;

      CREATE TRIGGER IF NOT EXISTS trg_artifacts_task_insert
      BEFORE INSERT ON artifacts
      WHEN NOT EXISTS (SELECT 1 FROM tasks WHERE id = NEW.task_id)
      BEGIN SELECT RAISE(ABORT, 'artifacts.task_id references missing task'); END;
      CREATE TRIGGER IF NOT EXISTS trg_artifacts_task_update
      BEFORE UPDATE OF task_id ON artifacts
      WHEN NOT EXISTS (SELECT 1 FROM tasks WHERE id = NEW.task_id)
      BEGIN SELECT RAISE(ABORT, 'artifacts.task_id references missing task'); END;

      CREATE TRIGGER IF NOT EXISTS trg_leases_task_insert
      BEFORE INSERT ON leases
      WHEN NOT EXISTS (SELECT 1 FROM tasks WHERE id = NEW.task_id)
      BEGIN SELECT RAISE(ABORT, 'leases.task_id references missing task'); END;
      CREATE TRIGGER IF NOT EXISTS trg_leases_task_update
      BEFORE UPDATE OF task_id ON leases
      WHEN NOT EXISTS (SELECT 1 FROM tasks WHERE id = NEW.task_id)
      BEGIN SELECT RAISE(ABORT, 'leases.task_id references missing task'); END;
    `,
  },
  {
    version: 7,
    name: 'topic agent session preferences',
    sql: `
      CREATE TABLE IF NOT EXISTS topic_agent_session_preferences (
        topic_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (topic_id, agent_id)
      );
      CREATE INDEX IF NOT EXISTS idx_topic_session_preferences_session
        ON topic_agent_session_preferences(session_id);

      CREATE TRIGGER IF NOT EXISTS trg_topic_session_preferences_insert
      BEFORE INSERT ON topic_agent_session_preferences
      WHEN NOT EXISTS (
        SELECT 1 FROM agent_sessions s
        WHERE s.id = NEW.session_id
          AND s.topic_id = NEW.topic_id
          AND s.agent_id = NEW.agent_id
      )
      BEGIN SELECT RAISE(ABORT, 'topic session preference references invalid topic/agent/session'); END;
      CREATE TRIGGER IF NOT EXISTS trg_topic_session_preferences_update
      BEFORE UPDATE ON topic_agent_session_preferences
      WHEN NOT EXISTS (
        SELECT 1 FROM agent_sessions s
        WHERE s.id = NEW.session_id
          AND s.topic_id = NEW.topic_id
          AND s.agent_id = NEW.agent_id
      )
      BEGIN SELECT RAISE(ABORT, 'topic session preference references invalid topic/agent/session'); END;
    `,
  },

  {
    version: 8,
    name: 'connector identity and durable communications',
    sql: `
      ALTER TABLE conversation_bindings ADD COLUMN connector_id TEXT;

      ALTER TABLE tasks ADD COLUMN origin_message_id TEXT;
      ALTER TABLE tasks ADD COLUMN created_by_agent_id TEXT;
      ALTER TABLE tasks ADD COLUMN last_report_message_id TEXT;

      CREATE TABLE IF NOT EXISTS communication_messages (
        id TEXT PRIMARY KEY,
        schema INTEGER NOT NULL,
        kind TEXT NOT NULL,
        delivery_class TEXT NOT NULL,
        owner_id TEXT,
        tenant_id TEXT,
        sender_agent_id TEXT,
        sender_session_id TEXT,
        sender_role TEXT NOT NULL,
        sender_principal_id TEXT,
        recipient_agent_id TEXT,
        recipient_session_id TEXT,
        recipient_role TEXT NOT NULL,
        topic_id TEXT,
        task_id TEXT,
        thread_id TEXT,
        parent_message_id TEXT,
        idempotency_key TEXT NOT NULL,
        priority TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        attachment_refs_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER,
        state TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        last_error TEXT,
        delivered_at INTEGER,
        acked_at INTEGER
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_communication_idempotency
        ON communication_messages(idempotency_key);
      CREATE INDEX IF NOT EXISTS idx_communication_recipient_state
        ON communication_messages(recipient_agent_id, state, priority, created_at);
      CREATE INDEX IF NOT EXISTS idx_communication_task
        ON communication_messages(task_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_communication_topic
        ON communication_messages(topic_id, created_at);
    `,
  },
  {
    version: 9,
    name: 'task requester session for communication delivery',
    sql: `
      ALTER TABLE tasks ADD COLUMN created_by_agent_session_id TEXT;
    `,
  },
  {
    version: 10,
    name: 'communication claim recovery timestamp',
    sql: `
      ALTER TABLE communication_messages ADD COLUMN claimed_at INTEGER;
      CREATE INDEX IF NOT EXISTS idx_communication_claimed
        ON communication_messages(state, claimed_at);
    `,
  },
  {
    version: 11,
    name: 'agent groups and public worker grants',
    sql: `
      CREATE TABLE IF NOT EXISTS agent_groups (
        id TEXT PRIMARY KEY,
        schema INTEGER NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        kind TEXT NOT NULL,
        scope_kind TEXT NOT NULL,
        tenant_id TEXT,
        visibility TEXT NOT NULL,
        capabilities_json TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        scheduling_policy_json TEXT,
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_groups_kind
        ON agent_groups(kind, enabled, updated_at);
      CREATE INDEX IF NOT EXISTS idx_agent_groups_scope
        ON agent_groups(scope_kind, tenant_id, visibility);

      CREATE TABLE IF NOT EXISTS agent_group_members (
        group_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        weight INTEGER,
        added_by TEXT NOT NULL,
        added_at INTEGER NOT NULL,
        PRIMARY KEY (group_id, agent_id)
      );
      CREATE INDEX IF NOT EXISTS idx_agent_group_members_agent
        ON agent_group_members(agent_id, group_id);

      CREATE TABLE IF NOT EXISTS worker_grants (
        id TEXT PRIMARY KEY,
        schema INTEGER NOT NULL,
        group_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        allowed_capabilities_json TEXT NOT NULL,
        max_concurrent_tasks INTEGER NOT NULL,
        max_queued_tasks INTEGER NOT NULL,
        priority TEXT NOT NULL,
        expires_at INTEGER,
        enabled INTEGER NOT NULL,
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_worker_grants_group
        ON worker_grants(group_id, enabled, updated_at);
      CREATE INDEX IF NOT EXISTS idx_worker_grants_principal
        ON worker_grants(principal_id, tenant_id, enabled);

      CREATE TRIGGER IF NOT EXISTS trg_agent_group_members_group_insert
      BEFORE INSERT ON agent_group_members
      WHEN NOT EXISTS (SELECT 1 FROM agent_groups WHERE id = NEW.group_id)
      BEGIN SELECT RAISE(ABORT, 'agent_group_members.group_id references missing agent group'); END;
      CREATE TRIGGER IF NOT EXISTS trg_agent_group_members_group_update
      BEFORE UPDATE ON agent_group_members
      WHEN NOT EXISTS (SELECT 1 FROM agent_groups WHERE id = NEW.group_id)
      BEGIN SELECT RAISE(ABORT, 'agent_group_members.group_id references missing agent group'); END;
      CREATE TRIGGER IF NOT EXISTS trg_worker_grants_group_insert
      BEFORE INSERT ON worker_grants
      WHEN NOT EXISTS (SELECT 1 FROM agent_groups WHERE id = NEW.group_id)
      BEGIN SELECT RAISE(ABORT, 'worker_grants.group_id references missing agent group'); END;
      CREATE TRIGGER IF NOT EXISTS trg_worker_grants_group_update
      BEFORE UPDATE ON worker_grants
      WHEN NOT EXISTS (SELECT 1 FROM agent_groups WHERE id = NEW.group_id)
      BEGIN SELECT RAISE(ABORT, 'worker_grants.group_id references missing agent group'); END;
    `,
  },
  {
    version: 12,
    name: 'task worker group routing audit',
    sql: `
      ALTER TABLE tasks ADD COLUMN target_group_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_tasks_target_group
        ON tasks(target_group_id, created_at);
    `,
  },
  {
    version: 13,
    name: 'task public worker grant routing audit',
    sql: `
      ALTER TABLE tasks ADD COLUMN worker_grant_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_tasks_worker_grant
        ON tasks(worker_grant_id, created_at);
    `,
  },
  {
    version: 14,
    name: 'worker data policies and lifecycle leases',
    sql: `
      ALTER TABLE agent_groups ADD COLUMN data_policy_json TEXT;

      CREATE TABLE IF NOT EXISTS worker_data_leases (
        id TEXT PRIMARY KEY,
        schema INTEGER NOT NULL,
        task_id TEXT NOT NULL UNIQUE,
        group_id TEXT,
        worker_grant_id TEXT,
        agent_id TEXT NOT NULL,
        sandbox_name TEXT,
        state TEXT NOT NULL,
        policy_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        sealed_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        cleaned_at INTEGER,
        attempts INTEGER NOT NULL,
        last_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_worker_data_leases_due
        ON worker_data_leases(state, expires_at);
      CREATE INDEX IF NOT EXISTS idx_worker_data_leases_agent
        ON worker_data_leases(agent_id, created_at);
    `,
  },
  {
    version: 15,
    name: 'communication recipient team group reference',
    sql: `
      ALTER TABLE communication_messages ADD COLUMN recipient_group_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_communication_recipient_group
        ON communication_messages(recipient_group_id, created_at);
    `,
  },
  {
    version: 16,
    name: 'agent group archive lifecycle',
    sql: `
      ALTER TABLE agent_groups ADD COLUMN archived_at INTEGER;
      ALTER TABLE agent_groups ADD COLUMN archived_by TEXT;
      ALTER TABLE agent_groups ADD COLUMN archive_reason TEXT;
      CREATE INDEX IF NOT EXISTS idx_agent_groups_archived
        ON agent_groups(archived_at, enabled);
    `,
  },
  {
    version: 17,
    name: 'team group topic association',
    sql: `
      ALTER TABLE agent_groups ADD COLUMN topic_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_agent_groups_topic
        ON agent_groups(topic_id, kind);
    `,
  },
  {
    version: 18,
    name: 'team task delegation audit',
    sql: `
      ALTER TABLE tasks ADD COLUMN team_group_id TEXT;
      ALTER TABLE tasks ADD COLUMN delegation_depth INTEGER;
      CREATE INDEX IF NOT EXISTS idx_tasks_team_group
        ON tasks(team_group_id, created_at);
    `,
  },
  {
    version: 19,
    name: 'team federation links and sender group audit',
    sql: `
      ALTER TABLE communication_messages ADD COLUMN sender_group_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_communication_sender_group
        ON communication_messages(sender_group_id, created_at);

      CREATE TABLE IF NOT EXISTS team_federation_links (
        id TEXT PRIMARY KEY,
        schema INTEGER NOT NULL,
        source_group_id TEXT NOT NULL,
        target_group_id TEXT NOT NULL,
        allowed_kinds_json TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(source_group_id, target_group_id)
      );
      CREATE INDEX IF NOT EXISTS idx_team_federation_source
        ON team_federation_links(source_group_id, enabled, updated_at);
      CREATE INDEX IF NOT EXISTS idx_team_federation_target
        ON team_federation_links(target_group_id, enabled, updated_at);

      CREATE TRIGGER IF NOT EXISTS trg_team_federation_source_insert
      BEFORE INSERT ON team_federation_links
      WHEN NOT EXISTS (SELECT 1 FROM agent_groups WHERE id = NEW.source_group_id)
      BEGIN SELECT RAISE(ABORT, 'team_federation_links.source_group_id references missing agent group'); END;
      CREATE TRIGGER IF NOT EXISTS trg_team_federation_target_insert
      BEFORE INSERT ON team_federation_links
      WHEN NOT EXISTS (SELECT 1 FROM agent_groups WHERE id = NEW.target_group_id)
      BEGIN SELECT RAISE(ABORT, 'team_federation_links.target_group_id references missing agent group'); END;
    `,
  },
  {
    version: 20,
    name: 'conversation routes',
    sql: `
      CREATE TABLE IF NOT EXISTS conversation_routes (
        connector_id TEXT NOT NULL DEFAULT '',
        conversation_key TEXT NOT NULL,
        topic_id TEXT NOT NULL,
        active_agent_id TEXT NOT NULL,
        active_agent_session_id TEXT,
        selected_by_kind TEXT NOT NULL,
        selected_by_id TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (connector_id, conversation_key)
      );
      CREATE INDEX IF NOT EXISTS idx_conversation_routes_topic
        ON conversation_routes(topic_id, updated_at);
      CREATE INDEX IF NOT EXISTS idx_conversation_routes_agent
        ON conversation_routes(active_agent_id, updated_at);

      CREATE TRIGGER IF NOT EXISTS trg_conversation_routes_topic_insert
      BEFORE INSERT ON conversation_routes
      WHEN NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
      BEGIN SELECT RAISE(ABORT, 'conversation_routes.topic_id references missing topic'); END;

      CREATE TRIGGER IF NOT EXISTS trg_conversation_routes_topic_update
      BEFORE UPDATE OF topic_id ON conversation_routes
      WHEN NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
      BEGIN SELECT RAISE(ABORT, 'conversation_routes.topic_id references missing topic'); END;

      CREATE TRIGGER IF NOT EXISTS trg_conversation_routes_session_insert
      BEFORE INSERT ON conversation_routes
      WHEN NEW.active_agent_session_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM agent_sessions
          WHERE id = NEW.active_agent_session_id
            AND topic_id = NEW.topic_id
            AND agent_id = NEW.active_agent_id
        )
      BEGIN SELECT RAISE(ABORT, 'conversation_routes.active_agent_session_id references invalid agent session'); END;

      CREATE TRIGGER IF NOT EXISTS trg_conversation_routes_session_update
      BEFORE UPDATE OF active_agent_session_id, active_agent_id, topic_id ON conversation_routes
      WHEN NEW.active_agent_session_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM agent_sessions
          WHERE id = NEW.active_agent_session_id
            AND topic_id = NEW.topic_id
            AND agent_id = NEW.active_agent_id
        )
      BEGIN SELECT RAISE(ABORT, 'conversation_routes.active_agent_session_id references invalid agent session'); END;
    `,
  },
  {
    version: 21,
    name: 'team lead grants and task tree coordination',
    sql: `
      ALTER TABLE tasks ADD COLUMN root_task_id TEXT;
      ALTER TABLE tasks ADD COLUMN coordinator_agent_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_tasks_root_task
        ON tasks(root_task_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_tasks_coordinator
        ON tasks(coordinator_agent_id, status);

      CREATE TABLE IF NOT EXISTS team_lead_grants (
        id TEXT PRIMARY KEY,
        schema INTEGER NOT NULL,
        scope_kind TEXT NOT NULL,
        conversation_key TEXT,
        team_group_id TEXT,
        root_task_id TEXT,
        leader_agent_id TEXT NOT NULL,
        permissions_json TEXT NOT NULL,
        max_delegation_depth INTEGER NOT NULL,
        max_fanout INTEGER NOT NULL,
        expires_at INTEGER,
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_team_lead_grants_team
        ON team_lead_grants(team_group_id, leader_agent_id, revoked_at, expires_at);
      CREATE INDEX IF NOT EXISTS idx_team_lead_grants_task
        ON team_lead_grants(root_task_id, leader_agent_id, revoked_at, expires_at);
      CREATE INDEX IF NOT EXISTS idx_team_lead_grants_conversation
        ON team_lead_grants(conversation_key, leader_agent_id, revoked_at, expires_at);

      CREATE TRIGGER IF NOT EXISTS trg_team_lead_grants_team_insert
      BEFORE INSERT ON team_lead_grants
      WHEN NEW.scope_kind = 'team'
        AND NOT EXISTS (SELECT 1 FROM agent_groups WHERE id = NEW.team_group_id)
      BEGIN SELECT RAISE(ABORT, 'team_lead_grants.team_group_id references missing agent group'); END;

      CREATE TRIGGER IF NOT EXISTS trg_team_lead_grants_task_insert
      BEFORE INSERT ON team_lead_grants
      WHEN NEW.scope_kind = 'task'
        AND NOT EXISTS (SELECT 1 FROM tasks WHERE id = NEW.root_task_id)
      BEGIN SELECT RAISE(ABORT, 'team_lead_grants.root_task_id references missing task'); END;
    `,
  },
  {
    version: 22,
    name: 'task proposals work tasks and execution grants',
    sql: `
      CREATE TABLE IF NOT EXISTS task_proposals (
        proposal_id TEXT PRIMARY KEY,
        topic_id TEXT NOT NULL,
        status TEXT NOT NULL,
        plan_version INTEGER NOT NULL,
        plan_digest TEXT NOT NULL,
        approval_id TEXT,
        data_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_task_proposals_topic_updated
        ON task_proposals(topic_id, updated_at);
      CREATE INDEX IF NOT EXISTS idx_task_proposals_status
        ON task_proposals(status, updated_at);

      CREATE TABLE IF NOT EXISTS proposal_task_links (
        proposal_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        role TEXT NOT NULL,
        weight REAL,
        data_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY(proposal_id, task_id, role)
      );
      CREATE INDEX IF NOT EXISTS idx_proposal_task_links_task
        ON proposal_task_links(task_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_proposal_task_links_proposal
        ON proposal_task_links(proposal_id, created_at);

      CREATE TABLE IF NOT EXISTS work_tasks (
        task_id TEXT PRIMARY KEY,
        topic_id TEXT NOT NULL,
        status TEXT NOT NULL,
        parent_task_id TEXT,
        root_task_id TEXT,
        approved_plan_version INTEGER NOT NULL,
        result_summary TEXT,
        artifact_count INTEGER,
        data_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_work_tasks_topic_updated
        ON work_tasks(topic_id, updated_at);
      CREATE INDEX IF NOT EXISTS idx_work_tasks_status
        ON work_tasks(status, updated_at);

      CREATE TABLE IF NOT EXISTS task_execution_grants (
        grant_id TEXT PRIMARY KEY,
        topic_id TEXT NOT NULL,
        grantee_agent_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        data_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_task_execution_grants_topic_grantee
        ON task_execution_grants(topic_id, grantee_agent_id, expires_at);
    `,
  },
  {
    version: 23,
    name: 'agent runs',
    sql: `
      CREATE TABLE IF NOT EXISTS agent_runs (
        run_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        task_id TEXT,
        agent_id TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        data_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_runs_task_started
        ON agent_runs(task_id, started_at);
      CREATE INDEX IF NOT EXISTS idx_agent_runs_session_started
        ON agent_runs(session_id, started_at);
    `,
  },
  {
    version: 24,
    name: 'repair entry routes and user agent grants after migration-version collision',
    sql: '',
    apply: (db) => {
      // Installed dev builds from different integration lines have both used
      // schema_migrations versions 22/23. Repair based on the actual table shape
      // instead of trusting those version numbers.
      const tableExists = (name: string) => db.prepare(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
      ).get(name) !== undefined
      const columns = (name: string) => new Set(
        (db.prepare(`PRAGMA table_info(${name})`).all() as unknown as Array<{ name: string }>).map(row => row.name),
      )

      db.exec(`
        CREATE TABLE IF NOT EXISTS conversation_entry_routes (
          id TEXT PRIMARY KEY,
          connector_id TEXT NOT NULL,
          platform_user_id TEXT NOT NULL,
          conversation_id TEXT NOT NULL,
          entry_agent_id TEXT NOT NULL,
          mode TEXT NOT NULL,
          topic_id TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE(connector_id, platform_user_id, conversation_id)
        );
        CREATE INDEX IF NOT EXISTS idx_conversation_entry_routes_connector
          ON conversation_entry_routes(connector_id, updated_at);
        CREATE INDEX IF NOT EXISTS idx_conversation_entry_routes_agent
          ON conversation_entry_routes(entry_agent_id, updated_at);
        CREATE TABLE IF NOT EXISTS user_agent_grants (
          id TEXT PRIMARY KEY,
          principal_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          connector_id TEXT,
          enabled INTEGER NOT NULL,
          expires_at INTEGER,
          revoked_at INTEGER,
          data_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_user_agent_grants_principal
          ON user_agent_grants(principal_id, enabled, updated_at);
        CREATE INDEX IF NOT EXISTS idx_user_agent_grants_agent
          ON user_agent_grants(agent_id, enabled, updated_at);
      `)

      if (tableExists('conversation_routes')) {
        const routeColumns = columns('conversation_routes')
        if (routeColumns.has('platform_user_id') && routeColumns.has('entry_agent_id')) {
          // A dev build from the approval line stored entry routes under the
          // legacy table name. Preserve those rows, then restore the legacy
          // table expected by ConversationRouteService.
          db.exec(`
            INSERT OR IGNORE INTO conversation_entry_routes (
              id, connector_id, platform_user_id, conversation_id, entry_agent_id,
              mode, topic_id, created_at, updated_at
            )
            SELECT id, connector_id, platform_user_id, conversation_id, entry_agent_id,
                   mode, topic_id, created_at, updated_at
            FROM conversation_routes;
            DROP TABLE conversation_routes;
          `)
        }
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS conversation_routes (
          connector_id TEXT NOT NULL DEFAULT '',
          conversation_key TEXT NOT NULL,
          topic_id TEXT NOT NULL,
          active_agent_id TEXT NOT NULL,
          active_agent_session_id TEXT,
          selected_by_kind TEXT NOT NULL,
          selected_by_id TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (connector_id, conversation_key)
        );
        CREATE INDEX IF NOT EXISTS idx_conversation_routes_topic
          ON conversation_routes(topic_id, updated_at);
        CREATE INDEX IF NOT EXISTS idx_conversation_routes_agent
          ON conversation_routes(active_agent_id, updated_at);
      `)
    },
  },
  {
    version: 25,
    name: 'team group unique coordinator',
    sql: `
      ALTER TABLE agent_groups ADD COLUMN coordinator_agent_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_agent_groups_coordinator
        ON agent_groups(coordinator_agent_id);
    `,
  },
  {
    version: 26,
    name: 'team coordinator epoch',
    sql: `
      ALTER TABLE agent_groups ADD COLUMN coordinator_epoch INTEGER;
    `,
  },
  {
    version: 27,
    name: 'event aggregate and task scheduling indexes',
    sql: `
      CREATE INDEX IF NOT EXISTS idx_events_aggregate_sequence
        ON events(aggregate_type, aggregate_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_tasks_agent_status_created
        ON tasks(agent_id, status, created_at);
      CREATE INDEX IF NOT EXISTS idx_tasks_target_group_status_created
        ON tasks(target_group_id, status, created_at);
      CREATE INDEX IF NOT EXISTS idx_tasks_worker_grant_status_created
        ON tasks(worker_grant_id, status, created_at);
    `,
  },
  {
    version: 28,
    name: 'task agent and team delegation indexes',
    sql: `
      CREATE INDEX IF NOT EXISTS idx_tasks_agent_created
        ON tasks(agent_id, created_at DESC, seq DESC);
      CREATE INDEX IF NOT EXISTS idx_tasks_topic_status_seq
        ON tasks(topic_id, status, seq);
      CREATE INDEX IF NOT EXISTS idx_tasks_team_group_status_created
        ON tasks(team_group_id, status, created_at);
      CREATE INDEX IF NOT EXISTS idx_tasks_parent_status
        ON tasks(parent_task_id, status);
    `,
  },
  {
    version: 29,
    name: 'communication wake reply and batching semantics',
    sql: `
      ALTER TABLE communication_messages ADD COLUMN wake INTEGER;
      ALTER TABLE communication_messages ADD COLUMN reply_expected INTEGER;
      ALTER TABLE communication_messages ADD COLUMN batchable INTEGER;
      CREATE INDEX IF NOT EXISTS idx_communication_thread
        ON communication_messages(thread_id, created_at);
    `,
  },
  {
    version: 30,
    name: 'durable task waiting registrations',
    sql: `
      CREATE TABLE IF NOT EXISTS task_waits (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        agent_session_id TEXT,
        kind TEXT NOT NULL,
        ref_id TEXT NOT NULL,
        thread_id TEXT,
        reason TEXT,
        session_occupied INTEGER NOT NULL,
        status TEXT NOT NULL,
        resume_text TEXT,
        created_at INTEGER NOT NULL,
        deadline_at INTEGER,
        resolved_at INTEGER,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_task_waits_active_ref
        ON task_waits(kind, ref_id, status);
      CREATE INDEX IF NOT EXISTS idx_task_waits_task_status
        ON task_waits(task_id, status, created_at);
      CREATE INDEX IF NOT EXISTS idx_task_waits_agent_status
        ON task_waits(agent_id, status, created_at);
      CREATE INDEX IF NOT EXISTS idx_task_waits_deadline
        ON task_waits(status, deadline_at);
    `,
  },
  {
    version: 31,
    name: 'workspace entity and additive workspace_id scope',
    sql: `
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        owner_principal_id TEXT NOT NULL,
        root_kind TEXT,
        root_ref TEXT,
        default_agent_id TEXT,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_workspaces_status
        ON workspaces(status, updated_at);
    `,
    apply: (db) => {
      const tableExists = (table: string): boolean => db.prepare(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
      ).get(table) !== undefined
      const columns = (table: string) => new Set(
        (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).map(row => row.name),
      )
      const addColumn = (table: string, column: string): void => {
        if (!tableExists(table)) return
        if (!columns(table).has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`)
      }
      addColumn('agent_sessions', 'workspace_id')
      addColumn('tasks', 'workspace_id')
      addColumn('schedules', 'workspace_id')
      addColumn('task_proposals', 'workspace_id')
      addColumn('work_tasks', 'workspace_id')
      addColumn('task_execution_grants', 'workspace_id')
      addColumn('conversation_routes', 'workspace_id')

      // Derive one virtual Workspace per legacy Topic. No host root is guessed:
      // an operator must explicitly map a host-workspace grant or shared-folder.
      db.exec(`
        INSERT OR IGNORE INTO workspaces (
          id, name, owner_principal_id, root_kind, root_ref, default_agent_id,
          status, created_at, updated_at
        )
        SELECT
          'workspace-legacy-' || id,
          title,
          'local-owner',
          NULL,
          NULL,
          default_agent_id,
          'active',
          created_at,
          updated_at
        FROM topics
      `)

      for (const table of [
        'agent_sessions',
        'tasks',
        'schedules',
        'task_proposals',
        'work_tasks',
        'task_execution_grants',
        'conversation_routes',
      ]) {
        if (!tableExists(table)) continue
        db.exec(`
          UPDATE ${table}
          SET workspace_id = 'workspace-legacy-' || topic_id
          WHERE workspace_id IS NULL AND topic_id IS NOT NULL AND topic_id <> ''
        `)
      }

      if (tableExists('agent_sessions')) {
        db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_workspace ON agent_sessions(workspace_id, created_at)')
      }
      if (tableExists('tasks')) {
        db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_workspace ON tasks(workspace_id, created_at)')
      }
      if (tableExists('schedules')) {
        db.exec('CREATE INDEX IF NOT EXISTS idx_schedules_workspace ON schedules(workspace_id, created_at)')
      }
    },
  },

  {
    version: 32,
    name: 'agent workspace session preferences',
    sql: `
      CREATE TABLE IF NOT EXISTS agent_session_preferences (
        agent_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (agent_id, workspace_id)
      );
      CREATE INDEX IF NOT EXISTS idx_agent_session_preferences_session
        ON agent_session_preferences(session_id);
    `,
  },
  {
    version: 33,
    name: 'schedule team group scope',
    sql: `
      ALTER TABLE schedules ADD COLUMN team_group_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_schedules_workspace_updated
        ON schedules(workspace_id, updated_at);
      CREATE INDEX IF NOT EXISTS idx_schedules_team_updated
        ON schedules(team_group_id, updated_at);
    `,
  },
  {
    version: 34,
    name: 'task explicit workspace write intent',
    sql: `
      ALTER TABLE tasks ADD COLUMN workspace_write_intent TEXT;
      CREATE INDEX IF NOT EXISTS idx_tasks_workspace_intent
        ON tasks(workspace_id, workspace_write_intent, status);
    `,
  },
  {
    version: 35,
    name: 'task agent session transcript lookup',
    sql: `
      CREATE INDEX IF NOT EXISTS idx_tasks_agent_session_created
        ON tasks(agent_session_id, created_at, id);
    `,
  },

  {
    version: 36,
    name: 'nullable topic_id contract stage 1',
    sql: '',
    apply: (db) => {
      // Topic demotion Phase 4 contract (stage 1): make topic_id nullable on
      // the hard-scope/soft-label records while preserving every existing
      // column, index, trigger and row. Legacy sentinel writes continue to
      // work until domain layers switch to genuinely optional topicId.
      const targetTables = [
        'tasks',
        'agent_sessions',
        'schedules',
        'task_proposals',
        'work_tasks',
        'task_execution_grants',
        'conversation_routes',
      ] as const

      const tableExists = (name: string): boolean => db.prepare(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
      ).get(name) !== undefined
      const columnsOf = (name: string): string[] => (
        db.prepare(`PRAGMA table_info(${name})`).all() as unknown as Array<{ name: string }>
      ).map(row => row.name)

      // SQLite rewrites or rejects dependent triggers while referenced tables
      // are rebuilt. Capture and recreate every trigger around the rebuild.
      const triggers = db.prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL",
      ).all() as unknown as Array<{ name: string; sql: string }>
      for (const trigger of triggers) db.exec(`DROP TRIGGER IF EXISTS ${trigger.name}`)

      for (const table of targetTables) {
        if (!tableExists(table)) continue
        const columns = columnsOf(table)
        if (!columns.includes('topic_id')) continue
        const tableRow = db.prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
        ).get(table) as { sql?: string } | undefined
        const createSql = tableRow?.sql
        if (createSql === undefined || createSql === '') continue
        const indexSql = (
          db.prepare(
            "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL",
          ).all(table) as unknown as Array<{ sql: string }>
        ).map(row => row.sql)

        const tempTable = `${table}__v36`
        db.exec(`DROP TABLE IF EXISTS ${tempTable}`)
        const tempCreateSql = createSql
          .replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?[A-Za-z_][A-Za-z0-9_]*/i, `CREATE TABLE ${tempTable}`)
          .replace(/\btopic_id\s+TEXT\s+NOT\s+NULL\b/i, 'topic_id TEXT')
        db.exec(tempCreateSql)
        const columnList = columns.map(column => `"${column.replaceAll('"', '""')}"`).join(', ')
        db.exec(`INSERT INTO ${tempTable} (${columnList}) SELECT ${columnList} FROM ${table}`)
        db.exec(`DROP TABLE ${table}`)
        db.exec(`ALTER TABLE ${tempTable} RENAME TO ${table}`)
        for (const sql of indexSql) db.exec(sql)
      }

      const replacements: Readonly<Record<string, string>> = {
        trg_tasks_topic_insert: `CREATE TRIGGER trg_tasks_topic_insert
          BEFORE INSERT ON tasks
          WHEN NEW.topic_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
          BEGIN SELECT RAISE(ABORT, 'tasks.topic_id references missing topic'); END`,
        trg_tasks_topic_update: `CREATE TRIGGER trg_tasks_topic_update
          BEFORE UPDATE OF topic_id ON tasks
          WHEN NEW.topic_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
          BEGIN SELECT RAISE(ABORT, 'tasks.topic_id references missing topic'); END`,
        trg_agent_sessions_topic_insert: `CREATE TRIGGER trg_agent_sessions_topic_insert
          BEFORE INSERT ON agent_sessions
          WHEN NEW.topic_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
          BEGIN SELECT RAISE(ABORT, 'agent_sessions.topic_id references missing topic'); END`,
        trg_agent_sessions_topic_update: `CREATE TRIGGER trg_agent_sessions_topic_update
          BEFORE UPDATE OF topic_id ON agent_sessions
          WHEN NEW.topic_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
          BEGIN SELECT RAISE(ABORT, 'agent_sessions.topic_id references missing topic'); END`,
        trg_schedules_topic_insert: `CREATE TRIGGER trg_schedules_topic_insert
          BEFORE INSERT ON schedules
          WHEN NEW.topic_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
          BEGIN SELECT RAISE(ABORT, 'schedules.topic_id references missing topic'); END`,
        trg_schedules_topic_update: `CREATE TRIGGER trg_schedules_topic_update
          BEFORE UPDATE OF topic_id ON schedules
          WHEN NEW.topic_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
          BEGIN SELECT RAISE(ABORT, 'schedules.topic_id references missing topic'); END`,
        trg_conversation_routes_topic_insert: `CREATE TRIGGER trg_conversation_routes_topic_insert
          BEFORE INSERT ON conversation_routes
          WHEN NEW.topic_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
          BEGIN SELECT RAISE(ABORT, 'conversation_routes.topic_id references missing topic'); END`,
        trg_conversation_routes_topic_update: `CREATE TRIGGER trg_conversation_routes_topic_update
          BEFORE UPDATE OF topic_id ON conversation_routes
          WHEN NEW.topic_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM topics WHERE id = NEW.topic_id)
          BEGIN SELECT RAISE(ABORT, 'conversation_routes.topic_id references missing topic'); END`,
        // A route may now exist without a Topic label. Validate only the hard
        // scopes (Agent and, when both sides know it, Workspace).
        trg_conversation_routes_session_insert: `CREATE TRIGGER trg_conversation_routes_session_insert
          BEFORE INSERT ON conversation_routes
          WHEN NEW.active_agent_session_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM agent_sessions s
              WHERE s.id = NEW.active_agent_session_id
                AND s.agent_id = NEW.active_agent_id
                AND (NEW.topic_id IS NULL OR s.topic_id IS NULL OR s.topic_id = NEW.topic_id)
                AND (NEW.workspace_id IS NULL OR s.workspace_id IS NULL OR s.workspace_id = NEW.workspace_id)
            )
          BEGIN SELECT RAISE(ABORT, 'conversation_routes.active_agent_session_id references invalid agent session'); END`,
        trg_conversation_routes_session_update: `CREATE TRIGGER trg_conversation_routes_session_update
          BEFORE UPDATE OF active_agent_session_id, active_agent_id, topic_id, workspace_id ON conversation_routes
          WHEN NEW.active_agent_session_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM agent_sessions s
              WHERE s.id = NEW.active_agent_session_id
                AND s.agent_id = NEW.active_agent_id
                AND (NEW.topic_id IS NULL OR s.topic_id IS NULL OR s.topic_id = NEW.topic_id)
                AND (NEW.workspace_id IS NULL OR s.workspace_id IS NULL OR s.workspace_id = NEW.workspace_id)
            )
          BEGIN SELECT RAISE(ABORT, 'conversation_routes.active_agent_session_id references invalid agent session'); END`,
      }
      const recreated = new Set<string>()
      for (const trigger of triggers) {
        db.exec(replacements[trigger.name] ?? trigger.sql)
        recreated.add(trigger.name)
      }
      for (const [name, sql] of Object.entries(replacements)) {
        if (!recreated.has(name)) db.exec(sql)
      }
    },
  },

  {
    version: 37,
    name: 'nullable lease topic_id contract stage 2',
    sql: '',
    apply: (db) => {
      // Leases derive from Tasks; a label-free Task must not force a sentinel
      // Topic id back into an otherwise scope-based queue. Keep all existing
      // columns, rows, indexes and triggers.
      const row = db.prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'leases'",
      ).get() as { sql?: string } | undefined
      const createSql = row?.sql
      if (createSql === undefined || !/\btopic_id\s+TEXT\s+NOT\s+NULL\b/i.test(createSql)) return
      const triggers = db.prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL",
      ).all() as unknown as Array<{ name: string; sql: string }>
      for (const trigger of triggers) db.exec(`DROP TRIGGER IF EXISTS ${trigger.name}`)
      const indexSql = (
        db.prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'leases' AND sql IS NOT NULL",
        ).all() as unknown as Array<{ sql: string }>
      ).map(item => item.sql)
      const columns = (db.prepare('PRAGMA table_info(leases)').all() as unknown as Array<{ name: string }>)
        .map(item => item.name)
      const temp = 'leases__v37'
      db.exec(`DROP TABLE IF EXISTS ${temp}`)
      db.exec(createSql
        .replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?[A-Za-z_][A-Za-z0-9_]*/i, `CREATE TABLE ${temp}`)
        .replace(/\btopic_id\s+TEXT\s+NOT\s+NULL\b/i, 'topic_id TEXT'))
      const list = columns.map(column => `"${column.replaceAll('"', '""')}"`).join(', ')
      db.exec(`INSERT INTO ${temp} (${list}) SELECT ${list} FROM leases`)
      db.exec('DROP TABLE leases')
      db.exec(`ALTER TABLE ${temp} RENAME TO leases`)
      for (const sql of indexSql) db.exec(sql)
      for (const trigger of triggers) db.exec(trigger.sql)
    },
  },


  {
    version: 38,
    name: 'cleanup legacy topic execution fields',
    sql: '',
    apply: (db) => {
      // TP4.1 Stage 3: Topic is a soft label. These columns only described
      // the old queue/session ownership model and must not be read or written.
      // Drop them in place while preserving the table, indexes and all rows.
      const table = db.prepare(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'topics'",
      ).get() as { present: number } | undefined
      if (table === undefined) return
      const columns = new Set(
        (db.prepare('PRAGMA table_info(topics)').all() as unknown as Array<{ name: string }>)
          .map(row => row.name),
      )
      for (const column of ['display_no', 'workspace_key', 'active_task_id', 'concurrency_policy']) {
        if (columns.has(column)) db.exec(`ALTER TABLE topics DROP COLUMN ${column}`)
      }
    },
  },

  {
    version: 39,
    name: 'drop legacy topic conversation key',
    sql: '',
    apply: (db) => {
      // TP4.1 Stage 4 Contract: ConversationRoute/ConversationBinding own
      // conversation identity. A Topic is only a label and no longer stores a
      // conversation lookup key.
      const table = db.prepare(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'topics'",
      ).get() as { present: number } | undefined
      if (table === undefined) return
      const columns = new Set(
        (db.prepare('PRAGMA table_info(topics)').all() as unknown as Array<{ name: string }>)
          .map(row => row.name),
      )
      if (!columns.has('conversation_key')) return
      db.exec('DROP INDEX IF EXISTS idx_topics_conversation')
      db.exec('ALTER TABLE topics DROP COLUMN conversation_key')
    },
  },

  {
    version: 40,
    name: 'task display title',
    sql: '',
    apply: (db) => {
      // Optional human-readable title for delegated task headers and reports.
      // Existing rows keep NULL and fall back to requestExcerpt in presentation.
      const columns = new Set(
        (db.prepare('PRAGMA table_info(tasks)').all() as unknown as Array<{ name: string }>)
          .map(row => row.name),
      )
      if (!columns.has('title')) db.exec('ALTER TABLE tasks ADD COLUMN title TEXT')
      if (!columns.has('result_path')) db.exec('ALTER TABLE tasks ADD COLUMN result_path TEXT')
    },
  },

  {
    version: 41,
    name: 'immutable task origin',
    sql: '',
    apply: (db) => {
      // TaskOrigin is persisted at creation and never derived from the mutable
      // ConversationRoute or Topic label. Existing rows keep NULL for fallback.
      const columns = new Set(
        (db.prepare('PRAGMA table_info(tasks)').all() as unknown as Array<{ name: string }>)
          .map(row => row.name),
      )
      const additions: readonly [string, string][] = [
        ['origin_connector_id', 'TEXT'],
        ['origin_principal_id', 'TEXT'],
        ['origin_conversation_key', 'TEXT'],
        ['origin_workspace_id', 'TEXT'],
        ['origin_agent_session_id', 'TEXT'],
      ]
      for (const [column, type] of additions) {
        if (!columns.has(column)) db.exec(`ALTER TABLE tasks ADD COLUMN ${column} ${type}`)
      }
      db.exec(`CREATE INDEX IF NOT EXISTS idx_tasks_origin
        ON tasks(origin_connector_id, origin_principal_id, origin_conversation_key)`)
    },
  },

  {
    version: 42,
    name: 'conversation route session triggers ignore soft topic label',
    sql: '',
    apply: (db) => {
      // Topic is a soft label after Phase 4. A route may be relabeled without
      // dropping its active AgentSession, so the route/session consistency
      // trigger must validate only the hard scopes (Agent and, when both sides
      // know it, Workspace). The v36 definition accidentally kept a Topic
      // equality predicate, which rejected `/tag <new-topic>` with
      // 'conversation_routes.active_agent_session_id references invalid agent session'.
      const routeTable = db.prepare(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'conversation_routes'",
      ).get()
      if (routeTable === undefined) return
      db.exec('DROP TRIGGER IF EXISTS trg_conversation_routes_session_insert')
      db.exec('DROP TRIGGER IF EXISTS trg_conversation_routes_session_update')
      db.exec(`
        CREATE TRIGGER trg_conversation_routes_session_insert
        BEFORE INSERT ON conversation_routes
        WHEN NEW.active_agent_session_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM agent_sessions s
            WHERE s.id = NEW.active_agent_session_id
              AND s.agent_id = NEW.active_agent_id
              AND (NEW.workspace_id IS NULL OR s.workspace_id IS NULL OR s.workspace_id = NEW.workspace_id)
          )
        BEGIN SELECT RAISE(ABORT, 'conversation_routes.active_agent_session_id references invalid agent session'); END;

        CREATE TRIGGER trg_conversation_routes_session_update
        BEFORE UPDATE OF active_agent_session_id, active_agent_id, workspace_id ON conversation_routes
        WHEN NEW.active_agent_session_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM agent_sessions s
            WHERE s.id = NEW.active_agent_session_id
              AND s.agent_id = NEW.active_agent_id
              AND (NEW.workspace_id IS NULL OR s.workspace_id IS NULL OR s.workspace_id = NEW.workspace_id)
          )
        BEGIN SELECT RAISE(ABORT, 'conversation_routes.active_agent_session_id references invalid agent session'); END;
      `)
    },
  },

]
