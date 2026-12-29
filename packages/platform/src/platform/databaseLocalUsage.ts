
export type SqlScope = { clause: string; params: string[] };

export function withLocalUsageScope(base: SqlScope): SqlScope {
    return {
        clause: `${base.clause} AND provider NOT IN ('neox-cloud', 'Mevrel Cloud', 'Mevrel Cloud (订阅)', 'Mentonte Cloud', 'Neox Cloud', 'Neox Cloud (订阅)')`,
        params: base.params,
    };
}
