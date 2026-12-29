import { defineRailway, github, project, service, volume } from "railway/iac";
// This repository manages only its own resources in the environment. Other
// repositories export their own partial name.
// See https://docs.railway.com/infrastructure-as-code#multi-repo-projects
export const partial = "pocket-raid-tools";
export default defineRailway(() => {
  // SQLite WCL cache (CACHE_DB_PATH). Declared so IaC keeps it attached; omitting it detaches it.
  const data = volume("pocket-raid-tools-volume", { region: "sfo", sizeMB: 500 });

  const pocketRaidTools = service("pocket-raid-tools", {
    // Build from the root Dockerfile (server also serves apps/web/dist; see docs/DEPLOY.md).
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "Dockerfile",
      watchPatterns: [
        "**",
        "/.dockerignore",
        "!/apps/server/test/**",
        "!/apps/web/test/**",
        "!/apps/server/scripts/**",
        "!/apps/web/scripts/**",
        "!/scripts/**",
        "!/apps/server/vitest.config.ts",
        "!/apps/web/vitest.config.ts",
      ],
    },
    source: github("wilsonistyping/pocket-raid-tools", { branch: "main", checkSuites: false }),
    healthcheck: "/health",
    healthcheckTimeout: 120,
    replicas: { "sfo": 1 },
    volumeMounts: { "/data": data },
    deploy: { sleepApplication: true, restartPolicyType: "ALWAYS" },
  });

  return project("hospitable-warmth", {
    variables: { managed: false },
    resources: [pocketRaidTools, data],
  });
});
