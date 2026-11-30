// Enforces the modular-monolith boundaries described in CLAUDE.md.
// If a rule here blocks you, the fix is almost always to expose something
// through the other module's api.ts — not to loosen the rule.
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "module-public-api-only",
      comment: "Other modules may only import a module's api.ts or events.ts (rules 1 & 2).",
      severity: "error",
      from: { path: "^src/modules/([^/]+)/" },
      to: {
        path: "^src/modules/([^/]+)/",
        pathNot: [
          "^src/modules/$1/", // anything inside your own module is fine
          "^src/modules/[^/]+/(api|events)\\.ts$",
        ],
      },
    },
    {
      name: "outside-uses-public-api-only",
      comment: "Code outside modules (main.ts etc.) also goes through api.ts/events.ts.",
      severity: "error",
      from: { path: "^src/", pathNot: "^src/modules/" },
      to: {
        path: "^src/modules/",
        pathNot: "^src/modules/[^/]+/(api|events)\\.ts$",
      },
    },
    {
      name: "platform-is-independent",
      comment: "src/platform must never depend on business modules (rule 5).",
      severity: "error",
      from: { path: "^src/platform/" },
      to: { path: "^src/modules/" },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "not-to-dev-dep",
      comment: "Production code must not import devDependencies.",
      severity: "error",
      from: { path: "^src/", pathNot: "\\.test\\.ts$" },
      to: { dependencyTypes: ["npm-dev"] },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "\\.test\\.ts$" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default"],
      extensions: [".ts", ".js"],
    },
  },
};
