import { Badge } from "@/components/ui/badge"
import type { SettlementView } from "@/lib/settlements"

const STATUS: Record<SettlementView["status"], { label: string; className: string }> = {
  awaiting_payment: { label: "Awaiting payment", className: "bg-amber-100 text-amber-900" },
  buyer_reported_paid: { label: "Buyer says paid", className: "bg-blue-100 text-blue-900" },
  paid: { label: "Paid", className: "bg-green-100 text-green-900" },
  defaulted: { label: "Not paid", className: "bg-red-100 text-red-900" },
  cancelled: { label: "Cancelled", className: "bg-secondary text-muted-foreground" },
}

export function SettlementStatus({ s }: { s: Pick<SettlementView, "status" | "overdue"> }) {
  const st = STATUS[s.status]
  const overdue = s.overdue && (s.status === "awaiting_payment" || s.status === "buyer_reported_paid")
  return (
    <span className="flex flex-wrap gap-1.5">
      <Badge className={st.className}>{st.label}</Badge>
      {overdue && <Badge className="bg-red-100 text-red-900">Overdue</Badge>}
    </span>
  )
}
