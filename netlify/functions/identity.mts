import type { UserSignupEvent } from "@netlify/functions";

// Assigns a role when someone accepts an invite or signs up.
// The owner's email (MANAGER_EMAIL) becomes manager; everyone else is a caller.
// Role changes take effect on the person's next login or token refresh.
export default {
  userSignup(event: UserSignupEvent) {
    const manager = (process.env.MANAGER_EMAIL || "").toLowerCase();
    const email = (event.user.email || "").toLowerCase();
    const role = manager && email === manager ? "manager" : "caller";
    return {
      user: {
        ...event.user,
        appMetadata: { ...event.user.appMetadata, roles: [role] },
      },
    };
  },
};
