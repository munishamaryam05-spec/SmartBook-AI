# SmartBook AI account menu update

This update changes the shared top navigation and account actions:

- Public navigation shows Sign in (no public Settings or Get started button).
- When a Patient, Clinic Admin, or Platform Super Admin token is present for the active workspace, the top-right navigation shows an account menu.
- The account menu opens Settings & preferences and Sign out.
- Sign out clears the three role-specific browser tokens and returns to the homepage.
- The standalone Sign Out buttons were removed from the Patient, Clinic Admin, and Platform Super Admin dashboard headers.
- The settings screen includes a Back to dashboard action and retains the existing local language/theme/reminder preferences.
- Existing Patient Portal profile editing and Clinic Admin clinic configuration are retained.

## Verification

`npm run typecheck` passed in the preparation environment.

A production build could not be completed in this environment because the copied `node_modules` did not contain Rollup's Linux optional native package. On Windows, run `npm.cmd install` in this project folder before running `npm.cmd run build`.
