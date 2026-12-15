Set fso = CreateObject("Scripting.FileSystemObject")
Set WshShell = CreateObject("WScript.Shell")
strDir = fso.GetParentFolderName(WScript.ScriptFullName)
strScript = fso.BuildPath(strDir, "start-relay.ps1")
strProjFile = fso.BuildPath(strDir, "phone-b-project.txt")
strCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & strScript & """ -Port 8422 -NoAuth -ScopeProjectFile """ & strProjFile & """ -Background"
WshShell.Run strCmd, 0, False
