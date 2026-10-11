import swaggerJSDoc from "swagger-jsdoc";
import swaggerUi from "swagger-ui-express";
import { Application } from "express";
import logger from "@/utils/logger";

const options: swaggerJSDoc.Options = {
  definition: {
    openapi: "3.0.0",
    info: {
      title: "Flower Web API",
      version: "1.0.0",
      description: "Tài liệu API cho hệ thống Flower Web",
    },
    servers: [
      {
        url: "http://localhost:5000",
        description: "Development Server",
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },
    },
    security: [
      {
        bearerAuth: [],
      },
    ],
  },
  apis: ["./src/module/**/*.swagger.yaml"],
};

const swaggerSpec = swaggerJSDoc(options);

export const setupSwagger = (app: Application) => {
  // Không công khai tài liệu API trên production
  if (process.env.NODE_ENV === "production" && process.env.ENABLE_SWAGGER !== "true") return;
  app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));
  logger.info(`Docs available at http://localhost:${process.env.PORT || 5000}/api/docs`);
};
