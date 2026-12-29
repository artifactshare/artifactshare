# Waits for a button in the window of the installed app, and can press it.
param([Parameter(Mandatory)][string]$Name, [switch]$Press)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

$desktop = [Windows.Automation.AutomationElement]::RootElement
$isApp = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, '議事録')
$isButton = [Windows.Automation.AndCondition]::new(
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button),
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $Name))

foreach ($i in 1..60) {
    $window = $desktop.FindFirst('Children', $isApp)
    $button = if ($window) { $window.FindFirst('Descendants', $isButton) }
    if ($button) {
        if ($Press) { $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
        "Found the button $Name."
        exit 0
    }
    Start-Sleep 2
}
if (-not $window) { throw 'the app has no window' }
$all = $window.FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition)
throw "no button $Name among: $(($all | ForEach-Object { $_.Current.Name }) -join ' | ')"
