import { defineEventHandler, toWebRequest } from "h3";
import { xenonAdminHandler } from "../../utils/xenon";

export default defineEventHandler((event) => xenonAdminHandler(toWebRequest(event)));
