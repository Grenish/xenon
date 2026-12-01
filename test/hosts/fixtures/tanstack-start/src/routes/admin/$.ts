import { createFileRoute } from "@tanstack/react-router";
import { xenon } from "../../lib/xenon";

export const Route = createFileRoute("/admin/$")({
  server: {
    handlers: xenon.admin,
  },
});
