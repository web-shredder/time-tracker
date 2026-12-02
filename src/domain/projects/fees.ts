// Who sees a project's fee and rate figures (the total fee or cap, fee per hour, the estimate's
// rate): an owner or admin, or a person whose role is manager and who manages the project. The
// manager flag alone is not enough: a person with the member role who is flagged as a project's
// manager sees no money, as public.report_project_budgets and app.can_edit_project decide in the
// database (migration 0049).

export function canSeeProjectFees(role: string, managesProject: boolean): boolean {
  return role === "owner" || role === "admin" || (role === "manager" && managesProject);
}
