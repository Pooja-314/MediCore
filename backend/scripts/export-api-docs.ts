/** Regenerates docs/openapi.json and the Postman collection from src/docs/openapi.ts (single source of truth). */
import { writeFileSync } from "fs";
import path from "path";
import { openapi } from "../src/docs/openapi";

const docs = path.resolve(__dirname, "../../docs");
writeFileSync(path.join(docs, "openapi.json"), JSON.stringify(openapi, null, 2) + "\n");

const byTag = new Map<string, any[]>();
for (const [p, methods] of Object.entries<any>(openapi.paths)) {
  for (const [method, op] of Object.entries<any>(methods)) {
    const segs = p.replace(/^\//, "").split("/").map((s) => s.replace(/^\{(.+)\}$/, ":$1"));
    const body = op.requestBody?.content?.["application/json"]?.example;
    const isLogin = p === "/auth/login" || p === "/auth/refresh";
    const item: any = {
      name: `${method.toUpperCase()} ${p} — ${op.summary}`,
      request: {
        method: method.toUpperCase(),
        header: body ? [{ key: "Content-Type", value: "application/json" }] : [],
        url: { raw: `{{baseUrl}}/${segs.join("/")}`, host: ["{{baseUrl}}"], path: segs, variable: segs.filter((s) => s.startsWith(":")).map((s) => ({ key: s.slice(1), value: "" })) },
        ...(op.security?.length === 0 ? { auth: { type: "noauth" } } : {}),
        ...(body ? { body: { mode: "raw", raw: p === "/auth/refresh" ? "{\n  \"refreshToken\": \"{{refreshToken}}\"\n}" : JSON.stringify(body, null, 2) } } : {}),
      },
    };
    if (isLogin)
      item.event = [{ listen: "test", script: { exec: ["const j = pm.response.json();", 'if (j.data && j.data.token) pm.collectionVariables.set("token", j.data.token);', 'if (j.data && j.data.refreshToken) pm.collectionVariables.set("refreshToken", j.data.refreshToken);'] } }];
    const tag = op.tags?.[0] ?? "Other";
    byTag.set(tag, [...(byTag.get(tag) ?? []), item]);
  }
}
const collection = {
  info: { name: "MediCore API (synthetic data)", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json", description: "Run Auth > login first; the token is stored automatically. All demo users use Password123!." },
  auth: { type: "bearer", bearer: [{ key: "token", value: "{{token}}", type: "string" }] },
  variable: [
    { key: "baseUrl", value: "http://localhost:4000/api/v1" },
    { key: "token", value: "" },
    { key: "refreshToken", value: "" },
  ],
  item: [...byTag].map(([name, item]) => ({ name, item })),
};
writeFileSync(path.join(docs, "postman/MediCore.postman_collection.json"), JSON.stringify(collection, null, 2) + "\n");
console.log(`openapi: ${Object.keys(openapi.paths).length} paths; postman: ${collection.item.length} folders`);
