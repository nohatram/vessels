# dot.vessels

The Dot team's project tracker. Static site on GitHub Pages; sign-in and data live in Supabase. No project data belongs in this repo.

- `npm run dev` to work on it, `npm run build` to build. Pushing to `main` deploys.
- `supabase/schema.sql` holds the tables and the access rules. `npm test` runs it in an in-memory Postgres and checks every role.
- People sign in with Google. An email only gets in if it's on the access page (admin only).
- Roles: admin does everything, editors change tasks and industrial design, viewers read. A project with `private: true` shows only to admins and people marked "sees hidden".
