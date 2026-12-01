import { createAdminHandler, createHandler, getHttpXenon } from "xenon-cms/http";
import config from "./xenon.config";

export const xenon = getHttpXenon(config);
export const apiHandler = createHandler(config, { xenon });
export const adminHandler = createAdminHandler(config, { xenon });
