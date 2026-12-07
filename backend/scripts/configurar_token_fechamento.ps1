# Configura apenas a credencial do agendador no perfil Windows ATUAL.
# Nao grava a chave em arquivos do projeto nem a mostra no console.
$ErrorActionPreference = 'Stop'
$secure = Read-Host 'Cole a chave TELEFLUXO_CLOSE_JOB_TOKEN cadastrada no Render' -AsSecureString
$pointer = [IntPtr]::Zero
try {
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    if ($value.Length -lt 32) { throw 'A chave precisa ter pelo menos 32 caracteres.' }
    [Environment]::SetEnvironmentVariable('TELEFLUXO_CLOSE_JOB_TOKEN', $value, 'User')
    Write-Host 'Chave salva para este usuario do Windows. O valor nao foi exibido.' -ForegroundColor Green
    Write-Host 'Configure a tarefa agendada para executar com este MESMO usuario do Windows.'
} finally {
    if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    Remove-Variable value -ErrorAction SilentlyContinue
    Remove-Variable secure -ErrorAction SilentlyContinue
}
