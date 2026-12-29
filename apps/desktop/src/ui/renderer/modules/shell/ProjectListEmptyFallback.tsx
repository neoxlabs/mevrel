import React from 'react';

/** Project rows show their own empty hint. Don't put a second message above them. */
export function ProjectListEmptyFallback({ projectCount, children }: { projectCount: number; children: React.ReactNode }) {
  return projectCount > 0 ? null : <div className="neox-sidebar__empty">{children}</div>;
}
