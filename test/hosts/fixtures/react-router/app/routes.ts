import { type RouteConfig, index, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("posts/:slug", "routes/post.tsx"),
  route("api/xenon/*", "routes/api.xenon.ts"),
  route("admin", "routes/admin.ts", { id: "xenon-admin-root" }),
  route("admin/*", "routes/admin.ts", { id: "xenon-admin-splat" }),
] satisfies RouteConfig;
