-- workspaces.plan names a billing plan the app knows. A rebuild would be needed
-- for a CHECK constraint, so triggers refuse any other value instead.
CREATE TRIGGER workspaces_plan_known_insert
BEFORE INSERT ON workspaces
WHEN NEW.plan NOT IN ('free', 'plus', 'team')
BEGIN
  SELECT RAISE(ABORT, 'workspaces.plan must be free, plus or team');
END;

CREATE TRIGGER workspaces_plan_known_update
BEFORE UPDATE OF plan ON workspaces
WHEN NEW.plan NOT IN ('free', 'plus', 'team')
BEGIN
  SELECT RAISE(ABORT, 'workspaces.plan must be free, plus or team');
END;
