# Flows

A flow is a small ES module that uses the app as a person would. `capture.mjs` in this skill and `record.mjs` in `demo-video` both run it, so one file gives you captures and a video.

```js
// flow.mjs: a failed save keeps the input, and a retry saves once
export default async function ({ page, step, url }) {
  await step('Open the new task form', () => page.goto(`${url}/tasks/new`));

  await step('Enter a task', () => page.getByLabel('Title').fill('Water the plants'));

  await step('Saving fails and the input stays', async () => {
    await page.route('**/api/tasks', (route) => route.abort(), { times: 1 });
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('alert').waitFor();
    if ((await page.getByLabel('Title').inputValue()) !== 'Water the plants') throw new Error('The input was lost');
  });

  await step('Retry saves it once', async () => {
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('heading', { name: 'Tasks' }).waitFor();
  });

  await step('The task is there after a reload', async () => {
    await page.reload();
    const count = await page.getByText('Water the plants').count();
    if (count !== 1) throw new Error(`Expected one task, found ${count}`);
  });
}
```

| Given to the flow | What it is |
|---|---|
| `page` | A normal Playwright page |
| `step(name, action)` | Runs the action, then captures the screen. The name becomes the file name and the video caption |
| `url` | The value of `--url` |
| `viewport` | `{ name, width, height }`, for the rare step that exists at one size only |

## Write good flows

- **Name steps as outcomes**: "Retry saves it once", not "Click button 2".
- **Find things as people do**: by role, label and text. If you need a test id to find a button, its name may be missing.
- **Wait for a result, not for time.** Wait for the heading or the message that proves the step.
- **Check the behavior and throw** when it is wrong. A picture of a success message proves little.
- **Make it repeatable.** It runs once per screen size, so create what it needs and expect to run twice. A name that includes `viewport.name` keeps the runs apart.
- **Provoke the failure states** with `page.route`: abort a request, delay it, or answer with 500 or an empty list.

## Signing in

Save a session once and pass it with `--storage-state session.json`. Use a test account. Treat the file like a password: keep it outside the repository and delete it afterwards.

## Keyboard

```js
await step('Reach Save with the keyboard', async () => {
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab');
    if (await page.getByRole('button', { name: 'Save' }).evaluate((e) => e === document.activeElement)) return;
  }
  throw new Error('Save cannot be reached with the keyboard');
});
```

## Safety

The script refuses addresses outside this machine, because flows write data. This covers every request, also redirects, scripts and fonts. A page from another machine fails the step. A part of a page is only left out, and the script names its host. `--allow-remote` is for a test environment you are allowed to use, never for production.
