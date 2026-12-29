## Shell portability
If the repository is on Windows or the shell is PowerShell, use PowerShell-native commands such as
`Get-Content`, `Select-Object`, and `rg`. Do not invoke Unix-only commands such as `sed`, `awk`, or
`grep`; a shell error is not evidence about the change.
