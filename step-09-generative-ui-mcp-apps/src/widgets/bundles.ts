import ordersTableHtml from "./generated/orders-table.html?raw";
import salesChartHtml from "./generated/sales-chart.html?raw";
import orderFormHtml from "./generated/order-form.html?raw";

export const WIDGET_URIS = {
  ordersTable: "ui://stockroom/orders-table.html",
  salesChart: "ui://stockroom/sales-chart.html",
  orderForm: "ui://stockroom/order-form.html",
} as const;

export const WIDGET_RESOURCES = [
  {
    name: "Stockroom Orders Table",
    uri: WIDGET_URIS.ordersTable,
    description:
      "Interactive React orders table with status filter, search, column sorting, pagination via callServerTool, and host light/dark theme support.",
    html: ordersTableHtml,
  },
  {
    name: "Stockroom Sales Chart",
    uri: WIDGET_URIS.salesChart,
    description:
      "Interactive React revenue breakdown bar chart and numeric table with month/product/customer switching via callServerTool.",
    html: salesChartHtml,
  },
  {
    name: "Stockroom Order Entry Form",
    uri: WIDGET_URIS.orderForm,
    description:
      "Interactive React sales order entry form populated from company catalog/customers that submits directly via create_order through the host.",
    html: orderFormHtml,
  },
] as const;
