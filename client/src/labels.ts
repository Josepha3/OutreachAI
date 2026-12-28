import type { TrackingStatus } from "./api";

export const statusLabels: Record<TrackingStatus, string> = {
  awaiting_reply: "Awaiting reply",
  replied: "Replied",
  follow_up_due: "Follow-up due",
  follow_up_drafted: "Follow-up drafted",
  closed: "Closed",
  uncertain: "Uncertain delivery",
  bounced: "Bounced",
};
