## Tools
This read-only run allows reading only: read a file, list a folder, find files by name, search text in
files. Every other tool is refused, and one refused call can end the review without an answer. So no
commands (`git`, `rg`, `grep`, a test runner or any other), no subagents, no browser or web, no questions
and no permission requests. Do all the reading yourself, one file at a time, and only files named in
`files.txt` or the review input: do not guess file names and do not read outside this checkout. Where this
brief asks for a grep, use file search and quote the file and line. Where only running a test would settle
a point, say so and lower the confidence. Give the answer as your final message; do not write a plan or
any other file.
