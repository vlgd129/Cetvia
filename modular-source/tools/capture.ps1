param([Parameter(Mandatory=$true)][string]$OutputFile)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
$image = [System.Drawing.Bitmap]::new($bounds.Width, $bounds.Height)
try {
    $canvas = [System.Drawing.Graphics]::FromImage($image)
    try {
        $canvas.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
        $image.Save($OutputFile, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally { $canvas.Dispose() }
} finally { $image.Dispose() }
