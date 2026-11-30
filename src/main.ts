// Entry point. One image, three roles — the role is picked by a CLI flag so the
// same build can run as web replicas, a worker, or the scheduler.
const ROLES = ["web", "worker", "scheduler"] as const;
type Role = (typeof ROLES)[number];

export function parseRole(argv: string[]): Role {
  const arg = argv.find((a) => a.startsWith("--role="));
  const value = arg?.slice("--role=".length);
  if (!value || !(ROLES as readonly string[]).includes(value)) {
    throw new Error(`Missing or invalid --role. Expected one of: ${ROLES.join(", ")}`);
  }
  return value as Role;
}

if (import.meta.main) {
  const role = parseRole(process.argv.slice(2));
  console.log(`starting role=${role} (skeleton — nothing to run yet)`);
}
