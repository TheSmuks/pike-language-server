# module-not-found

```text
Module is neither mapping nor object
```

`import` names something that is not a module, or that Pike does not find.

## Example

```pike
import NoSuchModule;
```

## What to do

Check the spelling, and that the folder with the module is on the module path (`modulePaths`).

```pike
import Stdio;
```
