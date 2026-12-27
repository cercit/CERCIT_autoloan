// Assigning a case to an officer (sql/101): managers and the Head.
import { isDemoMode } from "./auth";
import { isSupabaseConfigured, supabase } from "./supabase";

export interface AssignableOfficer {
  id: string;
  name: string;
  role: string;
  openCases: number;
}
export interface Assignment {
  assignedTo: string | null;
  canAssign: boolean;
  officers: AssignableOfficer[];
}

const live = () => isSupabaseConfigured && !isDemoMode();

/** Who the case can go to; null when it can't be read (101 not run, or no right to assign). */
export async function getAssignment(applicationId: string): Promise<Assignment | null> {
  if (!live()) {
    return {
      assignedTo: null,
      canAssign: true,
      officers: [
        { id: "sample-1", name: "Rajeev Menon", role: "Credit officer", openCases: 4 },
        { id: "sample-2", name: "Priya Nair", role: "Credit officer", openCases: 7 },
      ],
    };
  }
  const { data, error } = await supabase.rpc("fn_assignable_officers", {
    p_application_id: applicationId,
  });
  if (error || !data) return null;
  return {
    assignedTo: data.assigned_to ?? null,
    canAssign: Boolean(data.can_assign),
    officers: (
      (data.officers ?? []) as { id: string; name: string; role: string; open_cases: number }[]
    ).map((o) => ({
      id: o.id,
      name: o.name,
      role: o.role,
      openCases: Number(o.open_cases),
    })),
  };
}

/** Assigns the case, or takes it back when `officerId` is null. */
export async function assignCase(applicationId: string, officerId: string | null): Promise<void> {
  if (!live()) return;
  const { error } = await supabase.rpc("fn_assign_case", {
    p_application_id: applicationId,
    p_officer: officerId,
  });
  if (error) throw new Error(error.message || "The case could not be assigned");
}
