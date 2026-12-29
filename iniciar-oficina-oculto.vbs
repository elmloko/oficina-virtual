' Arranca la oficina virtual en segundo plano (sin ventana). Se usa desde la carpeta Inicio de Windows.
' Si ya esta encendida no lanza otra, y si ya hay una pestana abierta no abre otra.
' Registro: data\oficina.log. Para reiniciarla o detenerla: en la web, Sistema > Resumen (o detener-oficina.cmd).
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = fso.GetParentFolderName(WScript.ScriptFullName)
If Not fso.FolderExists("data") Then fso.CreateFolder("data")

' Respuesta del servidor, o "" si no contesta.
Function Pedir(ruta)
  Pedir = ""
  On Error Resume Next
  Dim http
  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  http.setTimeouts 2000, 2000, 2000, 3000
  http.Open "GET", "http://127.0.0.1:4000" & ruta, False
  http.Send
  If Err.Number = 0 Then Pedir = http.responseText
  Err.Clear
End Function

If Pedir("/api/office") = "" Then sh.Run "cmd /c node server\launcher.js >> data\oficina.log 2>&1", 0, False

' Espera a que el servidor responda (hasta ~60 s).
listo = False
For i = 1 To 60
  If Pedir("/api/office") <> "" Then
    listo = True
    Exit For
  End If
  WScript.Sleep 1000
Next
If Not listo Then WScript.Quit 1

' Da hasta ~40 s a que las pestanas restauradas por el navegador se conecten; si alguna lo hace, no abre otra.
Set re = New RegExp
re.Pattern = """open"":\s*[1-9]"
For i = 1 To 40
  If re.Test(Pedir("/api/clients")) Then WScript.Quit 0
  WScript.Sleep 1000
Next
sh.Run "http://localhost:4000"