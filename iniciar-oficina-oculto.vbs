' Arranca la oficina virtual en segundo plano (sin ventana). Se usa desde la carpeta Inicio de Windows.
' Registro: data\oficina.log. Para reiniciarla o detenerla: en la web, Sistema > Resumen (o detener-oficina.cmd).
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = fso.GetParentFolderName(WScript.ScriptFullName)
If Not fso.FolderExists("data") Then fso.CreateFolder("data")
sh.Run "cmd /c node server\launcher.js >> data\oficina.log 2>&1", 0, False

' Espera a que el servidor responda (hasta ~60 s) y abre la oficina en el navegador.
url = "http://localhost:4000"
For i = 1 To 60
  WScript.Sleep 1000
  On Error Resume Next
  Set http = CreateObject("MSXML2.ServerXMLHTTP")
  http.Open "GET", url, False
  http.Send
  ok = (Err.Number = 0)
  Err.Clear
  On Error GoTo 0
  If ok Then
    ' Da tiempo a que las pestañas restauradas se reconecten y solo abre si ningún navegador está conectado.
    WScript.Sleep 10000
    check = "powershell -NoProfile -Command ""$c = Get-NetTCPConnection -RemotePort 4000 -State Established -EA 0 | ForEach-Object { (Get-Process -Id $_.OwningProcess -EA 0).ProcessName }; if ($c -match '^(chrome|msedge|firefox|brave|opera)$') { exit 10 }"""
    If sh.Run(check, 0, True) <> 10 Then sh.Run url
    Exit For
  End If
Next
