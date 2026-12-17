# The five steps for software

## 1. Delete

| Look at | Ask |
|---|---|
| Feature | Can people already reach the outcome another way? |
| Screen | Does it do more than open the next one? |
| Field | Who reads this value, and where? |
| Option | Did anyone ever change the default? |
| Dependency | Which lines of it do we use? |
| Abstraction | How many real callers are there today? |
| Service | Could a module in the existing process do this? |

**Done when** you can say what happens to the outcome without each remaining part.

## 2. Edit requirements

- Replace the request with the observed problem: who, doing what, saw what.
- Ask for the number behind "fast", "many" and "real time".
- Mark each limit as measured, contractual, legal or assumed. Challenge the assumed ones.
- Write acceptance checks that can fail.
- Write down what is not included, so that nobody builds it by accident.

**Done when** each requirement has a person, a reason and a test.

## 3. Simplify

- One complete slice through interface, logic and storage, usable even if every later idea is cancelled.
- The path includes failure: input stays, the message says what to do, a retry does not duplicate.
- Duplicate twice before you abstract. The third case shows the real shape.
- Fewer states. Each boolean doubles the combinations that someone has to test.

**Done when** a new colleague can follow the main path in the code without a guide.

## 4. Speed up

- For the user: fewer steps, sensible defaults, instant feedback, less waiting for the server.
- For the team: run the focused test first, keep changes small, make failures readable.
- Measure before you optimize. Keep the number, the workload and the commit.
- Try the simple design on the real load before you add a cache, a queue or a search service.

**Done when** the slowest remaining wait is known and accepted.

## 5. Automate last

Add a check, a job, a bot or an agent only when all of this is true:

- [ ] The step was done by hand several times with the same result.
- [ ] It fails when it should. You planted a defect and saw it.
- [ ] The failure message tells the next person what to do.
- [ ] Repeating it is safe.
- [ ] Someone owns it, and it can be switched off.
- [ ] It costs less than the mistakes it prevents.

**Done when** nothing is automated that you would not miss.
