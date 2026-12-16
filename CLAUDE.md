# CLAUDE.md

## Comments

Default to no comments. The compiler and tests never check them, so they go stale and mislead. If a name, type, assertion or test can say it, don't write a comment. Comment only the *why* the code cannot show, such as an external constraint, a counter-intuitive but required choice, or an invariant no assertion or test can hold, in one to three sentences. Comments state only the present: dates, incident stories, review rounds and "previously/used to" go in the commit message. No pointers to doc sections either. When you change code, update or delete the comments it affects.
