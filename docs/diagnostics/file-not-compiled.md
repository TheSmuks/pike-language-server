# file-not-compiled

Pike said nothing about this text, so mistakes that only the compiler finds are not shown.

## What to do

What the server finds by itself, such as syntax errors, is still shown.

The message says why. When the compiler crashed, the unfinished code that is being typed is mostly the cause, and the notice goes when the code is complete: the text is compiled again as soon as it changes. After several crashes in a row the server waits up to 30 seconds and then asks again by itself.
