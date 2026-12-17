/* Runs inside the Zepp phone app. Hands the workout chosen on the settings page to the watch. */
import { BaseSideService, settingsLib } from '@zeppos/zml/base-side'

const DEFAULT_CODE = '12x400@2:00r1:00'
function current() {
  let settings = null
  try { settings = JSON.parse(settingsLib.getItem('settings') || 'null') } catch (e) {}
  return { code: settingsLib.getItem('workoutCode') || DEFAULT_CODE, settings }
}

AppSideService(
  BaseSideService({
    onInit() {},
    onRequest(req, res) {
      if (req.method === 'GET_WORKOUT') res(null, current())
      else res('unknown method')
    },
    onSettingsChange({ key }) {
      if (key === 'workoutCode' || key === 'settings') this.call({ method: 'WORKOUT', params: current() })
    },
    onRun() {},
    onDestroy() {},
  }),
)
