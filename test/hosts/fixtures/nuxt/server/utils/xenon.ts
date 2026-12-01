import { createAdminHandler, createHandler, getHttpXenon } from "xenon-cms/http";
import config from "../xenon.config";

export const xenon = getHttpXenon(config);
export const xenonApiHandler = createHandler(config, { xenon });
export const xenonAdminHandler = createAdminHandler(config, { xenon });
