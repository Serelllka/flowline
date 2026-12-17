CREATE TABLE artifacts (
    id TEXT PRIMARY KEY,
    repository_id TEXT NOT NULL REFERENCES repositories(id),
    head_version_id TEXT,
    payload TEXT NOT NULL
);
CREATE INDEX artifacts_repository ON artifacts(repository_id, id);
CREATE TABLE artifact_versions (
    id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id),
    ordinal INTEGER NOT NULL CHECK(ordinal > 0),
    content TEXT NOT NULL,
    payload TEXT NOT NULL,
    origin_key TEXT UNIQUE,
    UNIQUE(artifact_id, ordinal)
);
CREATE TRIGGER artifact_versions_immutable_update BEFORE UPDATE ON artifact_versions
BEGIN SELECT RAISE(ABORT, 'artifact versions are immutable'); END;
CREATE TRIGGER artifact_versions_immutable_delete BEFORE DELETE ON artifact_versions
BEGIN SELECT RAISE(ABORT, 'artifact versions are immutable'); END;
CREATE TABLE artifact_targets (
    repository_id TEXT NOT NULL REFERENCES repositories(id),
    pipeline_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    declaration_id TEXT NOT NULL,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id),
    PRIMARY KEY(repository_id, pipeline_id, node_id, declaration_id)
);
CREATE TABLE project_context_revisions (
    id TEXT PRIMARY KEY,
    repository_id TEXT NOT NULL REFERENCES repositories(id),
    revision INTEGER NOT NULL CHECK(revision > 0),
    payload TEXT NOT NULL,
    UNIQUE(repository_id, revision)
);
CREATE TABLE project_context_heads (
    repository_id TEXT PRIMARY KEY REFERENCES repositories(id),
    revision_id TEXT NOT NULL REFERENCES project_context_revisions(id)
);
CREATE TABLE project_context_artifacts (
    revision_id TEXT NOT NULL REFERENCES project_context_revisions(id),
    alias TEXT NOT NULL,
    version_id TEXT NOT NULL REFERENCES artifact_versions(id),
    PRIMARY KEY(revision_id, alias)
);
CREATE TRIGGER project_context_revisions_immutable_update BEFORE UPDATE ON project_context_revisions
BEGIN SELECT RAISE(ABORT, 'project context revisions are immutable'); END;
CREATE TRIGGER project_context_revisions_immutable_delete BEFORE DELETE ON project_context_revisions
BEGIN SELECT RAISE(ABORT, 'project context revisions are immutable'); END;
