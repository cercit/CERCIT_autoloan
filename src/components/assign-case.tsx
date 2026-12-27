import { UserCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { assignCase, getAssignment, type Assignment } from "@/lib/assign-api";

const NOBODY = "nobody";

/** For managers and the Head: who works on this case. Shows nothing when it can't be assigned. */
export function AssignCase({
  applicationId,
  onAssigned,
}: {
  applicationId: string;
  onAssigned: () => Promise<unknown>;
}) {
  const [info, setInfo] = useState<Assignment | null>(null);
  const [pick, setPick] = useState(NOBODY);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const next = await getAssignment(applicationId).catch(() => null);
    setInfo(next);
    setPick(next?.assignedTo ?? NOBODY);
  }, [applicationId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!info?.canAssign) return null;
  const current = info.assignedTo ?? NOBODY;

  async function save() {
    setSaving(true);
    try {
      await assignCase(applicationId, pick === NOBODY ? null : pick);
      const name = info?.officers.find((o) => o.id === pick)?.name;
      toast.success(
        name ? `Case assigned to ${name}` : "Case taken back. Every officer can see it.",
      );
      await Promise.all([load(), onAssigned()]);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex w-full items-center gap-2 sm:w-auto">
      <Select value={pick} onValueChange={setPick} disabled={saving}>
        <SelectTrigger className="min-w-0 flex-1 sm:w-64" aria-label="Assign this case to">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NOBODY}>Nobody (all officers see it)</SelectItem>
          {/* someone who can no longer take cases still shows as the current owner */}
          {info.assignedTo && !info.officers.some((o) => o.id === info.assignedTo) && (
            <SelectItem value={info.assignedTo}>Current officer</SelectItem>
          )}
          {info.officers.map((o) => (
            <SelectItem key={o.id} value={o.id}>
              {o.name}, {o.role} ({o.openCases} open)
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        variant="outline"
        size="sm"
        disabled={saving || pick === current}
        onClick={() => void save()}
      >
        <UserCheck className="size-4" /> {saving ? "Saving..." : "Assign"}
      </Button>
    </div>
  );
}
