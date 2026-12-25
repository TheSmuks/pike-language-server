# Install Pike

Pike 8.0 or newer gives you compiler errors, types in hovers, and more completion. Everything else works without it.

Do you have it already? In a terminal:

```bash
pike --version
```

## One version for the whole system

| System | How |
|---|---|
| Debian, Ubuntu | `sudo apt install pike8.0` |
| macOS | `brew install pike` |
| Arch Linux | the package [`pike`](https://aur.archlinux.org/packages/pike) in the AUR |
| Windows | the `.msi` from [pike.lysator.liu.se](https://pike.lysator.liu.se/download/pub/pike/latest-stable/) |
| Anything else | the source, or a build for Linux, from [the same page](https://pike.lysator.liu.se/download/pub/pike/latest-stable/) |

## Several versions side by side

[pvm](https://github.com/TheSmuks/pvm) installs Pike below your home directory on Linux and macOS, and switches between versions:

```bash
git clone https://github.com/TheSmuks/pvm.git ~/.pvm
. ~/.pvm/pvm.sh
pvm install --latest
```

Add the second line to your shell's configuration to have `pvm` in every terminal.

## If the editor does not find it

An editor started from the desktop may not have the `PATH` of your terminal. Then name the program:

- **VS Code:** set `pike.languageServer.path` to the whole path, such as `/usr/local/bin/pike`.
- **Other editors:** the option `pikeBinaryPath`. See [Other editors](https://github.com/TheSmuks/pike-language-server/blob/main/docs/other-editors.md#options).
