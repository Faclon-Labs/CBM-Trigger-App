/**
 * The page's single Highcharts instance with every module it uses.
 *
 * - Modules register on the instance `highcharts` exposes, so the core loads
 *   first and from the same entry the design SDK imports.
 * - Exporting (local by default in v12) and export-data are registered by
 *   the SDK's Chart module, whose `exportChart` drives the download menus.
 *   Importing them here as well would make the dev pre-bundler evaluate
 *   them ahead of the core.
 */
import Highcharts from 'highcharts'
import '@faclon-labs/design-sdk/Chart'
import 'highcharts/modules/accessibility'
import 'highcharts/modules/heatmap'
import 'highcharts/modules/no-data-to-display'

export { Highcharts }
