import { defineEventHandler, toWebRequest } from "h3";
import { xenonApiHandler } from "../../../utils/xenon";

export default defineEventHandler((event) => xenonApiHandler(toWebRequest(event)));
