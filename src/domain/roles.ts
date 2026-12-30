export type Role = 'operator' | 'manager' | 'owner';
export const ROLES: Role[] = ['operator', 'manager', 'owner'];
export const ROLE_NAMES: Record<Role, string> = { operator: 'Pump operator', manager: 'Manager', owner: 'Owner' };

// The table "What each role can see and do", P1 to P12, and the money rules in docs/sales-and-cash-rules.md.
const ALLOWED = {
  enterReadings: ['operator', 'manager', 'owner'], // P1
  seeStock: ['manager', 'owner'], // P2
  seeCosts: ['manager', 'owner'], // P3
  enterDelivery: ['operator', 'manager', 'owner'], // P4
  confirmDelivery: ['manager', 'owner'], // P5
  correctOpenDay: ['manager', 'owner'], // P6
  askCorrection: ['manager', 'owner'], // P7
  approve: ['owner'], // P7 and P8
  adjustStock: ['manager', 'owner'], // P8
  closeDay: ['manager', 'owner'], // P9
  setUp: ['manager', 'owner'], // P10
  changeLimits: ['owner'], // P11
  manageUsers: ['owner'], // P11
  readAudit: ['manager', 'owner'], // P12
  handOverMoney: ['operator', 'manager', 'owner'], // M3
  countMoney: ['manager', 'owner'], // M4
  seeMoney: ['manager', 'owner'], // M10
  setPrices: ['manager', 'owner'], // M1
} satisfies Record<string, Role[]>;

export type Action = keyof typeof ALLOWED;
export const can = (role: Role, action: Action) => (ALLOWED[action] as Role[]).includes(role);
