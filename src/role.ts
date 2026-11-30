// One image, three roles — the role is picked by a CLI flag so the same build can run
// as stateless web replicas, a queue worker, or the (single) scheduler.
export const ROLES = ["web", "worker", "scheduler"] as const;
export type Role = (typeof ROLES)[number];

export function parseRole(argv: string[]): Role {
  const arg = argv.find((a) => a.startsWith("--role="));
  const value = arg?.slice("--role=".length);
  if (!value || !(ROLES as readonly string[]).includes(value)) {
    throw new Error(`Missing or invalid --role. Expected one of: ${ROLES.join(", ")}`);
  }
  return value as Role;
}
