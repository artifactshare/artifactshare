# Waits for a button or a tab in the window of the installed app, and can press it. While the app starts, a
# press can get lost without an error, so it presses until the button goes away or is disabled, or,
# for a button that stays, until the button $Until is there. Several names are those of one button in
# different versions.
param([Parameter(Mandatory)][string[]]$Name, [switch]$Press, [string]$Until)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

$desktop = [Windows.Automation.AutomationElement]::RootElement
# The second name is that of older versions.
$isApp = [Windows.Automation.OrCondition]::new(
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'Artifact Share Meetings'),
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, '議事録'))
function Find-Button($window, [string[]]$names) {
    if (-not $window) { return }
    foreach ($name in $names) {
        $button = Find-Named $window $name
        if ($button) { return $button }
    }
}
function Find-Named($window, $name) {
    $isButton = [Windows.Automation.AndCondition]::new(
        [Windows.Automation.OrCondition]::new(
            [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button),
            [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::TabItem)),
        [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::IsEnabledProperty, $true),
        [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $name))
    $window.FindFirst('Descendants', $isButton)
}

$presses = 0
foreach ($i in 1..60) {
    $window = $desktop.FindFirst('Children', $isApp)
    $button = Find-Button $window $Name
    if ($button -and -not $Press) {
        "Found the button $Name."
        exit 0
    }
    $isDone = if ($Until) { Find-Button $window $Until } else { -not $button }
    if ($presses -and $isDone) {
        "Pressed the button $Name, $presses time(s)."
        exit 0
    }
    if ($button) {
        if ($button.Current.ControlType -eq [Windows.Automation.ControlType]::TabItem) {
            $button.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
        } else {
            $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        }
        $presses++
    }
    Start-Sleep 2
}
if ($presses) { throw "the button $Name did nothing after $presses presses" }
if (-not $window) { throw 'the app has no window' }
$all = $window.FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition)
throw "no button $Name among: $(($all | ForEach-Object { $_.Current.Name }) -join ' | ')"
