# Waits for a button in the window of the installed app, and can press it. While the app starts, a
# press can get lost without an error, so it presses until the button goes away or is disabled.
param([Parameter(Mandatory)][string]$Name, [switch]$Press)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

$desktop = [Windows.Automation.AutomationElement]::RootElement
# The second name is that of older versions.
$isApp = [Windows.Automation.OrCondition]::new(
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'Artifact Share Meetings'),
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, '議事録'))
$isButton = [Windows.Automation.AndCondition]::new(
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button),
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::IsEnabledProperty, $true),
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $Name))

$presses = 0
foreach ($i in 1..60) {
    $window = $desktop.FindFirst('Children', $isApp)
    $button = if ($window) { $window.FindFirst('Descendants', $isButton) }
    if ($button -and -not $Press) {
        "Found the button $Name."
        exit 0
    }
    if ($presses -and -not $button) {
        "Pressed the button $Name, $presses time(s)."
        exit 0
    }
    if ($button) {
        $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        $presses++
    }
    Start-Sleep 2
}
if ($presses) { throw "the button $Name is still there after $presses presses" }
if (-not $window) { throw 'the app has no window' }
$all = $window.FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition)
throw "no button $Name among: $(($all | ForEach-Object { $_.Current.Name }) -join ' | ')"
