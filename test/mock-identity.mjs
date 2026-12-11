// Shared via globalThis so the bundled copy and the test see the same user.
export function setUser(u){ globalThis.__testUser = u; }
export async function getUser(){ return globalThis.__testUser ?? null; }
export const admin = { listUsers: async()=>[], updateUser: async()=>({}) };
