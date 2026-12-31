// Uniqueness constraints and indexes of the tracker's graph (Neo4j 5, Community). Applied at every server start; idempotent.
// One statement per line ending in ';'. The model itself is graphql/schema.graphql; the reasons are in DESIGN.md.
CREATE CONSTRAINT release_id IF NOT EXISTS FOR (n:Release) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT item_id IF NOT EXISTS FOR (n:Item) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT work_id IF NOT EXISTS FOR (n:Work) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT bug_id IF NOT EXISTS FOR (n:Bug) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT decision_id IF NOT EXISTS FOR (n:Decision) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT option_id IF NOT EXISTS FOR (n:Option) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT evidence_id IF NOT EXISTS FOR (n:Evidence) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT stage_id IF NOT EXISTS FOR (n:Stage) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT check_id IF NOT EXISTS FOR (n:Check) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT review_id IF NOT EXISTS FOR (n:Review) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT note_id IF NOT EXISTS FOR (n:Note) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT comment_id IF NOT EXISTS FOR (n:Comment) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT agent_id IF NOT EXISTS FOR (n:Agent) REQUIRE n.id IS UNIQUE;
// I-120: one agent session (src/graph/sessions.ts)
CREATE CONSTRAINT session_id IF NOT EXISTS FOR (n:Session) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT owner_id IF NOT EXISTS FOR (n:Owner) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT branch_id IF NOT EXISTS FOR (n:Branch) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT worktree_id IF NOT EXISTS FOR (n:Worktree) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT queue_id IF NOT EXISTS FOR (n:Queue) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT change_id IF NOT EXISTS FOR (n:Change) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT counter_id IF NOT EXISTS FOR (n:Counter) REQUIRE n.id IS UNIQUE;
// Every record node (Release, Item, Work, Bug, Decision, Option, Evidence) also has the label Record and a uid
// "<kind>:<id>", unique across kinds, so one lookup finds the target of a comment, a link or a change.
CREATE CONSTRAINT record_uid IF NOT EXISTS FOR (n:Record) REQUIRE n.uid IS UNIQUE;
// The one sequence of all changes, the owner's own numbering, and the key that makes a replayed call apply once.
CREATE CONSTRAINT change_n IF NOT EXISTS FOR (n:Change) REQUIRE n.n IS UNIQUE;
CREATE CONSTRAINT change_owner_n IF NOT EXISTS FOR (n:Change) REQUIRE n.ownerN IS UNIQUE;
CREATE CONSTRAINT change_client_key IF NOT EXISTS FOR (n:Change) REQUIRE n.clientKey IS UNIQUE;
// Lookups the page and the saved queries make often.
CREATE INDEX change_at IF NOT EXISTS FOR (n:Change) ON (n.at);
CREATE INDEX change_picked_up IF NOT EXISTS FOR (n:Change) ON (n.kind, n.pickedUpAt);
CREATE INDEX bug_status_severity IF NOT EXISTS FOR (n:Bug) ON (n.status, n.effectiveSeverity);
CREATE INDEX work_state IF NOT EXISTS FOR (n:Work) ON (n.state);
CREATE INDEX item_status IF NOT EXISTS FOR (n:Item) ON (n.status);
CREATE INDEX decision_status IF NOT EXISTS FOR (n:Decision) ON (n.status);
CREATE INDEX changed_at IF NOT EXISTS FOR ()-[r:CHANGED]-() ON (r.at);
// The one node of server-kept facts (last export, last backup, bug sync).
CREATE CONSTRAINT meta_id IF NOT EXISTS FOR (n:Meta) REQUIRE n.id IS UNIQUE;
// Round 3: initiatives (P-001). The title is unique case-insensitively: `titleKey` is the lower-cased title, written with it.
CREATE CONSTRAINT initiative_id IF NOT EXISTS FOR (n:Initiative) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT initiative_title_key IF NOT EXISTS FOR (n:Initiative) REQUIRE n.titleKey IS UNIQUE;
// Round 4: the code cache (rebuilt from git and the project files by the sync, never in the export) and the judgements. `id` is the key text:
// Commit "<repo>:<sha>", File "<repo>:<path>", Folder "<repo>:<path>/", Package "<repo>:<name>", Repository the name.
CREATE CONSTRAINT repository_id IF NOT EXISTS FOR (n:Repository) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT commit_id IF NOT EXISTS FOR (n:Commit) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT file_id IF NOT EXISTS FOR (n:File) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT folder_id IF NOT EXISTS FOR (n:Folder) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT package_id IF NOT EXISTS FOR (n:Package) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT judgement_id IF NOT EXISTS FOR (n:Judgement) REQUIRE n.id IS UNIQUE;
CREATE INDEX commit_work IF NOT EXISTS FOR (n:Commit) ON (n.workSlug);
CREATE INDEX commit_at IF NOT EXISTS FOR (n:Commit) ON (n.at);
// Round 4, slice 2: the registry cache (Feature, Domain, FilePattern, Document, Tool, Command: rebuilt by the import) and research.
CREATE CONSTRAINT feature_id IF NOT EXISTS FOR (n:Feature) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT domain_id IF NOT EXISTS FOR (n:Domain) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT file_pattern_id IF NOT EXISTS FOR (n:FilePattern) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT document_id IF NOT EXISTS FOR (n:Document) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT tool_id IF NOT EXISTS FOR (n:Tool) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT command_id IF NOT EXISTS FOR (n:Command) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT research_id IF NOT EXISTS FOR (n:Research) REQUIRE n.id IS UNIQUE;
CREATE INDEX research_location IF NOT EXISTS FOR (n:Research) ON (n.repo, n.path);
CREATE INDEX judgement_kind IF NOT EXISTS FOR (n:Judgement) ON (n.kind);
// Round 5: projects (W202) and the short name of a release inside its project (W200).
CREATE CONSTRAINT project_id IF NOT EXISTS FOR (n:Project) REQUIRE n.id IS UNIQUE;
CREATE INDEX release_version IF NOT EXISTS FOR (n:Release) ON (n.version);
// Test knowledge (S1): observations. `id` is the key text: Run "<machine>/<runId>", StageResult "<run>#<stage>[#<label>]", Failure "<stage id>#<n>",
// Test the hash of "<repo>|<tier>|<file>|<project>|<title>", Machine and Tier the name, RunFile "<machine>/<folder>".
CREATE CONSTRAINT run_id IF NOT EXISTS FOR (n:Run) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT stage_result_id IF NOT EXISTS FOR (n:StageResult) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT failure_id IF NOT EXISTS FOR (n:Failure) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT test_id IF NOT EXISTS FOR (n:Test) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT machine_id IF NOT EXISTS FOR (n:Machine) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT tier_id IF NOT EXISTS FOR (n:Tier) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT run_file_id IF NOT EXISTS FOR (n:RunFile) REQUIRE n.id IS UNIQUE;
CREATE INDEX run_started IF NOT EXISTS FOR (n:Run) ON (n.startedAt);
CREATE INDEX failure_signature IF NOT EXISTS FOR (n:Failure) ON (n.signature);
CREATE INDEX judgement_run IF NOT EXISTS FOR (n:Judgement) ON (n.runId);
// Extracted facts (I-133, D723): their own label, never Record (src/graph/extracted.ts).
CREATE CONSTRAINT extracted_id IF NOT EXISTS FOR (n:Extracted) REQUIRE n.id IS UNIQUE;
