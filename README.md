# Sprints: a personal task tracker

A simple task tracker with due dates and sprints. It works on desktop and phone, has a password login, and syncs between your devices.

- **Hosting:** GitHub Pages (free)
- **Login and data:** Supabase (free tier)
- **Views:**
  - **Today:** what's overdue, due today, in progress and coming up this week
  - **Sprint:** a To do / In progress / Done board for the selected sprint
  - **Backlog:** tasks that aren't in a sprint yet

Until you complete step 2 the app runs in **demo mode**, which saves tasks in your browser only. That's handy for trying it out.

---

## Setup (about 15 minutes, one time)

### 1. Create the database (Supabase)

1. Go to <https://supabase.com>, sign up for free, and click **New project**. Pick any name and region, and save the database password somewhere (you won't need it for this app).
2. When the project is ready, open **SQL Editor** in the left menu and click **New query**.
3. Open `supabase-setup.sql` from this folder, copy all of it, paste it in and click **Run**. You should see "Success".

### 2. Connect the app to Supabase

1. In Supabase, click **Connect** at the top of the project (or go to **Project Settings → API Keys**).
2. Copy the **Project URL** and the **publishable key** (`sb_publishable_…`; older projects call it the `anon` key).
3. Open `config.js` and paste them in place of `YOUR_SUPABASE_URL` and `YOUR_SUPABASE_KEY`.

> The publishable key is meant to be public, so it's safe in a public repo. Your data is protected by the login plus the security rules the SQL set up. **Never** paste the `secret` / `service_role` key.

### 3. Put it on GitHub Pages

1. Sign in to <https://github.com> and click **New repository**. Name it, for example, `tasks`, set it to **Public** (free Pages needs public repos), and click **Create repository**.
2. On the new repo page, click **uploading an existing file** (or **Add file → Upload files**). Drag in **all the files from this folder** and click **Commit changes**.
3. Go to the repo's **Settings → Pages**. Under *Build and deployment*, choose **Deploy from a branch**, set the branch to **main** and the folder to **/ (root)**, then click **Save**.
4. After a minute or two your app is live at `https://<your-github-username>.github.io/tasks/`.

### 4. Create your account

1. In Supabase, go to **Authentication → URL Configuration** and set **Site URL** to your GitHub Pages address from step 3.
2. Open your app, click **First time here? Create your account**, and enter your email and a password.
3. Supabase emails you a confirmation link. Click it, then sign in.
   (To skip the email, turn off **Confirm email** under **Authentication → Sign In / Providers → Email** *before* you sign up.)

### 5. Lock it down to just you

1. In Supabase, go to **Authentication → Sign In / Providers** and turn **off** "Allow new users to sign up".
2. In `config.js`, change `allowSignUp: true` to `allowSignUp: false` and upload the updated file to GitHub.

> Even if someone else signed up, the database rules mean they could only ever see *their own* empty list, never yours. Step 5 simply stops strangers from creating accounts at all.

### 6. Add it to your phone's home screen

Open your app's URL on your phone and sign in once. It remembers you after that.
- **iPhone (Safari):** Share → **Add to Home Screen**
- **Android (Chrome):** ⋮ menu → **Add to Home screen** / **Install app**

---

## Using it

- **+ button** (bottom right): add a task with notes, due date, priority, sprint and status.
- **Tick circle:** mark a task done (tap again to undo).
- **← / →** on the sprint board: move a task between To do, In progress and Done.
- **Tap a task** to edit it, move it to another sprint, or delete it.
- **Sprints** default to 2 weeks, and each new one starts the day after the previous one ends. You can change the dates.
- Switching back to the app reloads your latest tasks, so changes from your other device show up.

## Good to know

- **Supabase pauses free projects after about a week with no use.** If you take a break and the app won't load, sign in to supabase.com and click **Restore project**. Your data is kept.
- To update the app later, upload the changed files to the repo again. Pages redeploys automatically.
