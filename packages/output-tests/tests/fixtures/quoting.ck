# Contract text that is awkward inside a generated string literal or comment: quotes in a date format,
# backslashes and comment delimiters in descriptions, and content types whose bodies are inline.

options {
    keys: {
        area: quoting
    }
    services: {
        ReportService: "#src/services/report.service.js"
    }
}

# A report stored under C:\users\reports, with a date format holding a quoted literal
contract Report: {
    id: string
    month: date(format="yyyy'M'MM")
    at?: time(format="HH'h'mm")
    timeout?: duration(min="PT1S", max="PT5M")
}

operation /reports/{reportId}: {
    params: {
        reportId: string
    }
    get: { # reads from C:\users\new\x, never """ or */
        sdk: getReport
        service: ReportService.get
        response: {
            200: {
                application/json: Report
                headers: {
                    x-month: date(format="yyyy'M'MM")
                }
            }
        }
    }
    put: { # one inline body per content type, each validated by its own schema
        sdk: putReport
        service: ReportService.put
        request: {
            application/json: { title: string }
            application/vnd.report+json: { pages: int }
        }
        response: {
            204:
        }
    }
}
