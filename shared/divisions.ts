/** The two businesses kept in this system. Each has its own database file: shops, goods, customers, sales, employees. Owner accounts live in the first one and open both. */
export const DIVISIONS = [{ id: 'garmin', name: 'Garmin' }, { id: 'primus', name: 'Primus' }] as const;
export type Division = (typeof DIVISIONS)[number]['id'];
export const isDivision = (v: unknown): v is Division => DIVISIONS.some((d) => d.id === v);
