import { createFileRoute } from "@tanstack/react-router";
import { xenon } from "../../../lib/xenon";

export const Route = createFileRoute("/api/xenon/$")({
  server: {
    handlers: xenon.api,
  },
});
