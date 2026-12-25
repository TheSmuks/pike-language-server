# Run it

**Pike: Run File in Terminal** saves the file and runs it. The sample prints:

```text
Hello, world
```

If Pike finds a mistake, it is in the terminal and in the **Problems** panel. Click it there to go to the line.

- **Pike: Send Selection to Hilfe** tries a few lines in Pike's interactive prompt, without a file.
- A task of the type `pike` in `tasks.json` runs a file with arguments:

```json
{ "type": "pike", "file": "${workspaceFolder}/server.pike", "args": ["--port", "8080"], "label": "server" }
```

Running code needs a trusted workspace.
