# Build context is the "server" folder (so the database scripts are included).
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY api/PlanAhead.Api.csproj api/
RUN dotnet restore api/PlanAhead.Api.csproj
COPY api/ api/
COPY db/ db/
RUN dotnet publish api/PlanAhead.Api.csproj -c Release -o /out --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
COPY --from=build /out .
ENV ASPNETCORE_URLS=http://+:8080
EXPOSE 8080
VOLUME ["/data"]
ENTRYPOINT ["dotnet", "PlanAhead.Api.dll"]
