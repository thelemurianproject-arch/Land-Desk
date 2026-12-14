// Shared via globalThis so the bundled copy and the test see the same state.
export function setUser(u){ globalThis.__testUser = u; }
export async function getUser(){ return globalThis.__testUser ?? null; }
globalThis.__idUsers = globalThis.__idUsers || [];
export const admin = {
  listUsers: async () => globalThis.__idUsers,
  updateUser: async (id, attrs) => { const u = globalThis.__idUsers.find((x) => x.id === id); Object.assign(u, attrs); return u; },
  createUser: async ({ email, password, data }) => {
    if (globalThis.__idUsers.some((u) => u.email === email)) throw new Error("Email address already registered");
    const u = { id: "u" + (globalThis.__idUsers.length + 1), email, password, ...data }; globalThis.__idUsers.push(u); return u;
  },
};
