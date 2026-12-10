import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.interval("foundation-maintenance", { minutes: 1 }, internal.maintenance.sweep, {});
crons.interval("billing-maintenance", { minutes: 15 }, internal.billing.sweep, {});
export default crons;
