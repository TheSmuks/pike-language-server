# compile-timeout

Pike did not finish compiling the file in time, so its errors are not shown.

## What to do

Save the file to try again. If it happens every time, raise the time limit `pike.languageServer.worker.requestTimeoutMs` (initialization option `workerRequestTimeoutMs`), and look for a constant that takes long to compute.
