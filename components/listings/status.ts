export const LISTING_STATUS: Record<string, { label: string; className: string }> = {
  draft: { label: "Draft", className: "bg-secondary text-secondary-foreground" },
  pending_review: { label: "In review", className: "bg-amber-100 text-amber-900" },
  published: { label: "Approved", className: "bg-green-100 text-green-900" },
  rejected: { label: "Needs changes", className: "bg-red-100 text-red-900" },
  withdrawn: { label: "Withdrawn", className: "bg-secondary text-secondary-foreground" },
  sold: { label: "Sold", className: "bg-primary text-primary-foreground" },
}
